import { randomUUID } from 'node:crypto'
import type {
  CallToolResult,
  InputRequiredResult,
  McpServer,
  ServerContext,
  ToolAnnotations,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import { decide, gcodePermission } from './approval.ts'
import type { Permission, Permissions } from './config.ts'
import type { Fleet, Printer } from './fleet.ts'
import { decodeGcode, readGcodeLimits, screenGcode } from './gcode.ts'
import { describeLink, errorMessage } from './moonraker.ts'

type Result = CallToolResult | InputRequiredResult

const printerArg = z
  .string()
  .optional()
  .describe('Printer name from list_printers. Optional when only one is configured.')

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false }
const CONTROL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
}
const DESTRUCTIVE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
}

/**
 * Every Topsail tool. Each resolves its printer through the fleet, and each
 * gated one asks `decide` before touching the printer.
 */
export function registerTools(server: McpServer, fleet: Fleet): void {
  /** A tool whose printer must be reachable, optionally behind a gate. */
  function printerTool<Shape extends z.ZodRawShape>(
    name: string,
    config: {
      description: string
      annotations: ToolAnnotations
      input?: Shape
      /** `question` returns what to ask the person, or undefined when this call needs no permission. */
      gate?: {
        permission: (permissions: Permissions) => Permission
        question: (printer: Printer, args: z.infer<z.ZodObject<Shape>>) => string | undefined
      }
    },
    run: (printer: Printer, args: z.infer<z.ZodObject<Shape>>) => Promise<Result>,
  ): void {
    const inputSchema = z
      .object({ printer: printerArg })
      .extend(config.input ?? ({} as Shape))
    server.registerTool(
      name,
      {
        description: config.description,
        annotations: config.annotations,
        inputSchema,
      },
      async (input, ctx: ServerContext) => {
        const args = input as { printer?: string } & z.infer<z.ZodObject<Shape>>
        try {
          const printer = fleet.get(args.printer)
          const question = config.gate?.question(printer, args)
          if (config.gate && question !== undefined) {
            const decision = decide(
              server,
              ctx,
              config.gate.permission(printer.config.permissions),
              question,
            )
            if (decision.type === 'return') {
              return decision.result
            }
          }
          return await run(printer, args)
        } catch (error) {
          return { content: [{ type: 'text', text: errorMessage(error) }], isError: true }
        }
      },
    )
  }

  server.registerTool(
    'list_printers',
    {
      description: 'List configured printers with their connection and print state.',
      annotations: READ,
    },
    async () =>
      json(
        [...fleet.printers.values()].map((printer) => ({
          printer: printer.config.name,
          connection: describeLink(printer.moonraker.link),
          state: printer.moonraker.objects.print_stats?.state,
          permissions: printer.config.permissions,
        })),
      ),
  )

  printerTool(
    'printer_status',
    {
      description:
        "Live status of one printer: print state, file, progress, temperatures, position and Klipper's message.",
      annotations: READ,
    },
    async (printer) => json(status(printer)),
  )

  printerTool(
    'list_files',
    {
      description: 'List G-code files on the printer, newest first.',
      annotations: READ,
      input: {
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async (printer, { limit }) => {
      const files = await printer.moonraker.call<
        { path: string; modified: number; size: number }[]
      >('server.files.list', { root: 'gcodes' })
      return json(
        files
          .toSorted((a, b) => b.modified - a.modified)
          .slice(0, limit)
          .map((file) => ({
            path: file.path,
            size: file.size,
            modified: new Date(file.modified * 1000).toISOString(),
          })),
      )
    },
  )

  printerTool(
    'webcam_snapshot',
    {
      description: "Take a picture from one of the printer's webcams.",
      annotations: READ,
      input: {
        camera: z.string().optional().describe('Webcam name. Defaults to the first enabled one.'),
      },
    },
    async (printer, { camera }) => {
      const { webcams } = await printer.moonraker.call<{
        webcams: { name: string; enabled: boolean; snapshot_url: string }[]
      }>('server.webcams.list')
      const webcam = webcams.find((cam) =>
        camera === undefined ? cam.enabled : cam.name === camera,
      )
      if (!webcam?.snapshot_url) {
        return text(
          `No webcam found. Webcams: ${webcams.map((cam) => cam.name).join(', ') || 'none'}.`,
          true,
        )
      }
      // Relative snapshot URLs are served by the printer's web server, not Moonraker's port.
      const base = new URL(printer.moonraker.url)
      base.port = ''
      const response = await fetch(new URL(webcam.snapshot_url, base), {
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        return text(`The webcam answered ${response.status}.`, true)
      }
      return {
        content: [
          {
            type: 'image',
            mimeType: response.headers.get('content-type') ?? 'image/jpeg',
            data: Buffer.from(await response.arrayBuffer()).toString('base64'),
          },
        ],
      }
    },
  )

  printerTool(
    'pause_print',
    {
      description: 'Pause the current print.',
      annotations: CONTROL,
      gate: { permission: (permissions) => permissions.control, question: (p) => `Pause the print on ${p.config.name}?` },
    },
    async (printer) => done(printer, 'printer.print.pause', 'Paused.'),
  )

  printerTool(
    'resume_print',
    {
      description: 'Resume a paused print.',
      annotations: CONTROL,
      gate: { permission: (permissions) => permissions.control, question: (p) => `Resume the print on ${p.config.name}?` },
    },
    async (printer) => done(printer, 'printer.print.resume', 'Resumed.'),
  )

  printerTool(
    'cancel_print',
    {
      description: "Cancel the current print. It can't be resumed afterwards.",
      annotations: DESTRUCTIVE,
      gate: { permission: (permissions) => permissions.control, question: (p) => `Cancel the print on ${p.config.name}?` },
    },
    async (printer) => done(printer, 'printer.print.cancel', 'Cancelled.'),
  )

  printerTool(
    'start_print',
    {
      description:
        'Start printing a G-code file from list_files. Check the bed is clear with webcam_snapshot first when a webcam exists.',
      annotations: DESTRUCTIVE,
      input: { filename: z.string().min(1).describe('Path from list_files.') },
      gate: {
        permission: (permissions) => permissions.start_print,
        question: (p, { filename }) =>
          `Start printing ${filename} on ${p.config.name}? Make sure the bed is clear.`,
      },
    },
    async (printer, { filename }) =>
      done(printer, 'printer.print.start', `Started ${filename}.`, { filename }),
  )

  server.registerTool(
    'upload_gcode',
    {
      description: 'Screen a sliced G-code file, upload it to Moonraker, and start or queue the print. Check the bed is clear first.',
      annotations: DESTRUCTIVE,
      inputSchema: z.object({
        printer: printerArg,
        name: z.string().regex(/^[a-z0-9][a-z0-9 ._-]{0,127}\.gcode$/i).describe('G-code filename without a path.'),
        bytes: z.string().describe('The complete sliced file as standard base64 (up to 16 MiB decoded).'),
      }),
    },
    async ({ printer: printerName, name, bytes: encoded }, ctx: ServerContext): Promise<Result> => {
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
        const bytes = decodeGcode(encoded)
        audit.size = bytes.length
        const printer = fleet.get(printerName)
        audit.printer = printer.config.name
        const upload = printer.config.upload
        if (!upload) throw new Error('Enable uploads for this printer in Topsail’s config first.')
        const script = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        const { heats } = screenGcode(script, await readGcodeLimits(printer.moonraker, upload, true))
        verdict = 'passed'

        const { start_print, heat } = printer.config.permissions
        const required = heats ? [start_print, heat] : [start_print]
        const permission = required.includes('deny') ? 'deny' : required.includes('ask') ? 'ask' : 'allow'
        const decision = decide(
          server, ctx, permission,
          `Upload and print ${name} (${bytes.length} bytes) on ${printer.config.name}? Make sure the bed is clear.`,
        )
        if (decision.type === 'return') {
          outcome = 'content' in decision.result ? 'permission refused' : 'approval requested'
          return decision.result
        }

        storedName = `${name.slice(0, -6)}-${id}.gcode`
        outcome = 'unknown'
        console.error(JSON.stringify({ ...audit, verdict, outcome: 'upload requested', storedName }))
        outcome = await printer.moonraker.uploadAndPrint(storedName, bytes)
        if (outcome === 'stored') {
          return { ...text(`Uploaded ${storedName}, but Moonraker did not start or queue it.`), isError: true }
        }
        return json({ filename: storedName, outcome })
      } catch (error) {
        const reason = errorMessage(error)
        const message = storedName
          ? `Upload or print outcome for ${storedName} is unknown. Check Moonraker before retrying. ${reason}`
          : reason
        return { ...text(message), isError: true }
      } finally {
        console.error(JSON.stringify({ ...audit, verdict, outcome, storedName }))
      }
    },
  )

  printerTool(
    'set_temperature',
    {
      description:
        "Set a heater's target temperature in °C, such as to preheat or cool down. 0 turns it off. Klipper refuses targets above the heater's max_temp. Doesn't wait to reach the target; check printer_status.",
      annotations: CONTROL,
      input: {
        heater: z
          .string()
          .describe('Heater name from printer_status, such as extruder or heater_bed.'),
        target: z.number().min(0).max(500),
      },
      gate: {
        permission: (permissions) => permissions.heat,
        question: (p, { heater, target }) =>
          target === 0 ? undefined : `Heat ${heater} on ${p.config.name} to ${target}°C?`,
      },
    },
    async (printer, { heater, target }) => {
      // Only names Klipper reported reach G-code, so nothing else can be injected.
      const heaters = heaterNames(printer)
      if (!heaters.includes(heater)) {
        return text(`No heater named "${heater}". Heaters: ${heaters.join(', ') || 'none'}.`, true)
      }
      await printer.moonraker.call('printer.gcode.script', {
        // `heater_generic chamber` is addressed as `chamber`.
        script: `SET_HEATER_TEMPERATURE HEATER=${heater.split(' ').at(-1)} TARGET=${target}`,
      })
      return text(target === 0 ? `Turned ${heater} off.` : `Heating ${heater} to ${target}°C.`)
    },
  )

  printerTool(
    'list_macros',
    {
      description:
        "List the printer's G-code macros with their descriptions and the parameters they read. Macros starting with _ are internal and hidden unless asked for.",
      annotations: READ,
      input: { include_internal: z.boolean().default(false) },
    },
    async (printer, { include_internal }) => {
      const { status } = await printer.moonraker.call<{
        status: { configfile: { settings: Record<string, { description?: string; gcode?: string }> } }
      }>('printer.objects.query', { objects: { configfile: ['settings'] } })
      const macros = Object.entries(status.configfile.settings)
        .filter(([section]) => section.startsWith('gcode_macro '))
        .map(([section, settings]) => ({
          name: section.slice('gcode_macro '.length).toUpperCase(),
          // Klipper's placeholder for macros without one.
          description: settings.description === 'G-Code macro' ? undefined : settings.description,
          params: [
            ...new Set(
              [...(settings.gcode ?? '').matchAll(/params\.(\w+)|params\[['"](\w+)['"]\]/gi)].map(
                (match) => (match[1] ?? match[2]!).toUpperCase(),
              ),
            ),
          ],
        }))
        .filter((macro) => include_internal || !macro.name.startsWith('_'))
        .toSorted((a, b) => a.name.localeCompare(b.name))
      return json(macros)
    },
  )

  printerTool(
    'run_gcode',
    {
      description:
        "Run screened G-code under the printer's strictest permission. Waits for it to finish, up to 5 minutes.",
      annotations: DESTRUCTIVE,
      input: { script: z.string().min(1).describe('One or more lines of G-code.') },
      gate: {
        permission: gcodePermission,
        question: (p, { script }) => `Run this G-code on ${p.config.name}?\n\n${script}`,
      },
    },
    async (printer, { script }) => {
      screenGcode(script, await readGcodeLimits(printer.moonraker, printer.config.upload, false))
      await printer.moonraker.call('printer.gcode.script', { script }, 300_000)
      return text('Done.')
    },
  )

  printerTool(
    'restart_klipper',
    {
      description:
        'Restart Klipper, for example after a shutdown. A firmware restart also resets the MCUs.',
      annotations: DESTRUCTIVE,
      input: { firmware: z.boolean().default(false) },
      gate: {
        permission: (permissions) => permissions.restart,
        question: (p, { firmware }) =>
          `${firmware ? 'Firmware restart' : 'Restart'} Klipper on ${p.config.name}?`,
      },
    },
    async (printer, { firmware }) =>
      done(
        printer,
        firmware ? 'printer.firmware_restart' : 'printer.restart',
        'Restarting.',
      ),
  )

  // Never gated: stopping a printer must always be possible.
  printerTool(
    'emergency_stop',
    {
      description:
        'Immediately halt the printer and turn off heaters. Use when something is going wrong; Klipper needs a firmware restart afterwards.',
      annotations: DESTRUCTIVE,
    },
    async (printer) => done(printer, 'printer.emergency_stop', 'Emergency stop sent.'),
  )
}

function status(printer: Printer) {
  const { link, objects } = printer.moonraker
  const name = printer.config.name
  if (link.type !== 'online' || link.klippy !== 'ready') {
    return { printer: name, connection: describeLink(link) }
  }
  const stats = objects.print_stats ?? {}
  return {
    printer: name,
    connection: 'ready',
    state: stats.state,
    file: stats.filename || undefined,
    progress: objects.virtual_sdcard?.progress,
    printSeconds: stats.print_duration,
    filamentMm: stats.filament_used,
    temperatures: Object.fromEntries(
      heaterNames(printer).map((heater) => [
        heater,
        { actual: objects[heater]?.temperature, target: objects[heater]?.target },
      ]),
    ),
    position: objects.toolhead?.position,
    homedAxes: objects.toolhead?.homed_axes,
    message:
      objects.display_status?.message || stats.message || undefined,
  }
}

function heaterNames(printer: Printer): string[] {
  const heaters = printer.moonraker.objects.heaters?.available_heaters
  return Array.isArray(heaters) ? heaters : []
}

async function done(
  printer: Printer,
  method: string,
  message: string,
  params?: Record<string, unknown>,
): Promise<CallToolResult> {
  await printer.moonraker.call(method, params)
  return text(message)
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: value }], isError }
}

function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2))
}
