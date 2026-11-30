import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { CONTROL, done, registerPrinterTool } from './shared.ts'

export function registerEmergencyStop(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'emergency_stop',
    {
      description:
        'Immediately halt the printer and turn off heaters. Use when something is going wrong; Klipper needs a firmware restart afterwards.',
      annotations: CONTROL,
    },
    async (printer) => done(printer, 'printer.emergency_stop', 'Emergency stop sent.'),
  )
}
