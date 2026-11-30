import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { describeLink } from '../moonraker.ts'
import { READ, json } from './shared.ts'

export function registerListPrinters(server: McpServer, fleet: Fleet): void {
  server.registerTool(
    'list_printers',
    {
      description: 'List configured printers with their saved Moonraker URLs, connection and print state. If empty, offer to help set up a printer with add_printer.',
      annotations: READ,
    },
    async () =>
      json(
        [...fleet.printers.values()].map((printer) => ({
          printer: printer.config.name,
          url: printer.moonraker.url,
          connection: describeLink(printer.moonraker.link),
          state: printer.moonraker.objects.print_stats?.state,
          permissions: printer.config.permissions,
        })),
      ),
  )
}
