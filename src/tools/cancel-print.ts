import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { DESTRUCTIVE, done, registerPrinterTool } from './shared.ts'

export function registerCancelPrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'cancel_print',
    {
      description: "Cancel the current print. It can't be resumed afterwards.",
      annotations: DESTRUCTIVE,
      gate: { permission: (permissions) => permissions.control, question: (p) => `Cancel the print on ${p.config.name}?` },
    },
    async (printer) => done(printer, 'printer.print.cancel', 'Cancelled.'),
  )
}
