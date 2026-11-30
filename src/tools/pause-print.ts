import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { CONTROL, done, registerPrinterTool } from './shared.ts'

export function registerPausePrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'pause_print',
    {
      description: 'Pause the current print.',
      annotations: CONTROL,
    },
    async (printer) => done(printer, 'printer.print.pause', 'Paused.'),
  )
}
