import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/server'
import { PrinterChange, type Fleet } from './fleet.ts'
import { status } from './tools/printer-status.ts'

/** Where a printer's live status is read and subscribed to. */
export const statusUri = (printer: string): string =>
  `topsail://printers/${printer}/status`

/**
 * Each printer's live status as a resource clients subscribe to, so they
 * hear of a change as Moonraker reports it instead of polling
 * `printer_status`.
 *
 * Who is subscribed depends on the connection's era. On a 2026 connection,
 * the SDK's listen router keeps the subscriptions and filters what is sent,
 * so every change is offered to it. On a 2025 one, `resources/subscribe`
 * says, and only those URIs are told of.
 */
export function registerPrinterResource(
  server: McpServer,
  fleet: Fleet,
  era: 'legacy' | 'modern',
): void {
  server.registerResource(
    'printer-status',
    new ResourceTemplate('topsail://printers/{printer}/status', {
      list: () => ({
        resources: [...fleet.printers.values()].map(({ name }) => ({
          uri: statusUri(name),
          name: `${name} status`,
          mimeType: 'application/json',
        })),
      }),
    }),
    {
      title: 'Printer status',
      description:
        'Live status of one printer, as printer_status returns it. Subscribe to hear when it changes.',
      mimeType: 'application/json',
    },
    (uri, { printer }) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(status(fleet.get(String(printer)))),
        },
      ],
    }),
  )

  const subscribed = new Set<string>()
  if (era === 'legacy') {
    server.server.setRequestHandler('resources/subscribe', ({ params }) => {
      subscribed.add(params.uri)
      return {}
    })
    server.server.setRequestHandler('resources/unsubscribe', ({ params }) => {
      subscribed.delete(params.uri)
      return {}
    })
  }

  // What each URI last told of. Moonraker reports fields the status leaves
  // out, so a change that doesn't alter the status isn't news.
  const told = new Map<string, string>()
  const onChange = (event: Event) => {
    const { printer } = event as PrinterChange
    const uri = statusUri(printer.name)
    if (era === 'legacy' && !subscribed.has(uri)) return
    const text = JSON.stringify(status(printer))
    if (told.get(uri) === text) return
    told.set(uri, text)
    server.server.sendResourceUpdated({ uri }).catch(() => {})
  }
  fleet.addEventListener('change', onChange)
  server.server.onclose = () => fleet.removeEventListener('change', onChange)
}
