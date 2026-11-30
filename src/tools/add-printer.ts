import { isIP } from 'node:net'
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  type ClientCapabilities,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { errorMessage, probeMoonraker } from '../moonraker.ts'
import { nameField, printerNameInput, text } from './shared.ts'

export function registerAddPrinter(server: McpServer, fleet: Fleet): void {
  const store = fleet.store

  server.registerTool('add_printer', {
    description: 'Set up a Klipper printer when the user asks to add one. Supply details the user already gave. If the tool reports missing fields, ask for those in chat and retry.',
    inputSchema: addFields.partial(),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (args, ctx) => {
    const missing = {
      ...(args.name === undefined ? { name: printerNameInput } : {}),
      ...(args.address === undefined ? { address: printerAddressInput } : {}),
    }
    const form = z.object(missing)
    const responses = ctx.mcpReq.inputResponses
    let details: unknown = args
    if (Object.keys(missing).length) {
      if (responses?.printer_details !== undefined) {
        const answer = acceptedContent(responses, 'printer_details', form)
        if (!answer) return text('Printer setup cancelled.', true)
        details = { ...args, ...answer }
      } else if (canElicitForm(server, ctx)) {
        return inputRequired({
          inputRequests: {
            printer_details: inputRequired.elicit({
              message: 'Enter the details for your Klipper printer.',
              requestedSchema: form,
            }),
          },
        })
      } else {
        return text(`Ask the user for the missing fields in chat, then retry: ${Object.keys(missing).join(', ')}.`, true)
      }
    }

    const parsed = addFields.safeParse(details)
    if (!parsed.success) return text(z.prettifyError(parsed.error), true)
    const { name, address } = parsed.data
    try {
      if (store.get(name)) return text(`A printer named "${name}" already exists.`, true)
      const { signal } = ctx.mcpReq
      let connection
      try {
        const url = moonrakerUrl(address)
        connection = { url, state: await probeMoonraker(url, signal) }
      } catch (error) {
        return text(`address: ${errorMessage(error)}`, true)
      }
      signal.throwIfAborted()
      if (!store.add(name, connection.url)) return text(`A printer named "${name}" already exists.`, true)
      fleet.refresh()
      return text(`Added "${name}" to list_printers. Moonraker responded and Klipper is ${connection.state}.`)
    } catch (error) {
      return text(errorMessage(error), true)
    }
  })
}

const printerAddressInput = z.string().describe('Printer IP address, hostname, or full Moonraker URL.')
const addFields = z.object({ name: nameField, address: printerAddressInput.trim().min(1) })

function moonrakerUrl(address: string): string {
  try {
    const host = isIP(address) === 6 ? `[${address}]` : address
    const isUrl = address.includes('://')
    if (!isUrl && !/^[\w.:[\]-]+$/.test(host)) throw new Error()
    const url = new URL(isUrl ? address : `http://${host}`)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw new Error()
    if (!isUrl && !url.port) url.port = '7125'
    return url.origin
  } catch {
    throw new Error('Enter a printer IP address, hostname, or full Moonraker HTTP(S) URL without credentials or a path.')
  }
}

function canElicitForm(server: McpServer, ctx: ServerContext): boolean {
  // Current requests carry capabilities in the envelope. Legacy clients advertise
  // them during initialization and used an empty elicitation object for forms.
  const envelope = ctx.mcpReq.envelope as { [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities } | undefined
  const { elicitation } = envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities() ?? {}
  return !!elicitation && ('form' in elicitation || Object.keys(elicitation).length === 0)
}
