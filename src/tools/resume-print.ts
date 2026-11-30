import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { DESTRUCTIVE, done, registerPrinterTool } from './shared.ts'

export function registerResumePrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'resume_print',
    {
      description: 'Resume a paused print.',
      annotations: DESTRUCTIVE,
    },
    async (printer) => done(printer, 'printer.print.resume', 'Resumed.'),
  )
}
