import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { CONTROL, done, registerPrinterTool } from './shared.ts'

export function registerResumePrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'resume_print',
    {
      description: 'Resume a paused print.',
      annotations: CONTROL,
      gate: { permission: (permissions) => permissions.control, question: (p) => `Resume the print on ${p.config.name}?` },
    },
    async (printer) => done(printer, 'printer.print.resume', 'Resumed.'),
  )
}
