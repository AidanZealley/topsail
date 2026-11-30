import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { readGcodeLimits, screenGcode } from '../gcode.ts'
import { errorMessage } from '../moonraker.ts'
import { CONTROL, json, printerArg, text } from './shared.ts'

const MAX_GCODE_BYTES = 16 * 1024 * 1024

export function registerUploadGcode(server: McpServer, fleet: Fleet): void {
  server.registerTool(
    'upload_gcode',
    {
      description: 'Screen a sliced G-code file and upload it to Moonraker for storage. Returns the saved filename, SHA-256 checksum and screening findings. Use start_print as a separate action to print the file.',
      annotations: CONTROL,
      inputSchema: z.object({
        printer: printerArg,
        path: z.string().refine(isAbsolute, 'Use an absolute path on the machine running Topsail.')
          .describe('Absolute host path to a sliced .gcode file, up to 16 MiB.'),
      }),
    },
    async ({ printer: printerName, path }, ctx) => {
      const name = basename(path)
      const id = randomUUID()
      const audit = {
        tool: 'upload_gcode',
        source: 'mcp',
        client: server.server.getClientVersion()?.name,
        id,
        name,
        printer: printerName,
        size: 0,
      }
      let verdict = 'rejected'
      let outcome = 'refused'
      let storedName: string | undefined
      try {
        if (!/\.gcode$/i.test(name)) throw new Error('Choose a .gcode file.')
        const bytes = await readGcodeFile(path, ctx.mcpReq.signal)
        audit.size = bytes.length
        const printer = fleet.get(printerName)
        audit.printer = printer.config.name
        const script = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        const { heats } = screenGcode(script, await readGcodeLimits(printer.moonraker))
        verdict = 'passed'

        ctx.mcpReq.signal.throwIfAborted()
        const stem = name.slice(0, -6).replace(/[^a-z0-9 ._-]/gi, '_').replace(/^[^a-z0-9]+/i, '').slice(0, 128)
        storedName = `${stem || 'print'}-${id}.gcode`
        outcome = 'unknown'
        console.error(JSON.stringify({ ...audit, verdict, outcome: 'upload requested', storedName }))
        const stored = await printer.moonraker.uploadGcode(storedName, bytes)
        outcome = 'stored'
        return json({
          printer: printer.config.name,
          ...stored,
          screening: { passed: true, hasPositiveHeaterTargets: heats },
        })
      } catch (error) {
        const reason = errorMessage(error)
        const message = storedName
          ? `Upload outcome for ${storedName} is unknown. Check Moonraker before retrying. ${reason}`
          : reason
        return text(message, true)
      } finally {
        console.error(JSON.stringify({ ...audit, verdict, outcome, storedName }))
      }
    },
  )
}


// Nonblocking open lets us reject a FIFO even when nothing has opened its write end.
async function readGcodeFile(path: string, signal: AbortSignal): Promise<Buffer<ArrayBuffer>> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('Choose a regular .gcode file.')
    if (stat.size > MAX_GCODE_BYTES) throw new Error('G-code exceeds the 16 MiB file limit.')
    if (stat.size === 0) throw new Error('Choose a nonempty .gcode file.')

    // The extra byte detects growth without reading an unbounded amount.
    const bytes = Buffer.allocUnsafe(stat.size + 1)
    let length = 0
    while (length < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_GCODE_BYTES) throw new Error('G-code exceeds the 16 MiB file limit.')
    if (length !== stat.size) throw new Error('The G-code file changed size during the read. Wait for it to finish writing and retry.')
    return bytes.subarray(0, length)
  } finally {
    await file.close()
  }
}
