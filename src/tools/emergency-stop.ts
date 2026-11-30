import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { DESTRUCTIVE, done, registerPrinterTool } from './shared.ts'

export function registerEmergencyStop(server: McpServer, fleet: Fleet): void {
  // Never gated: stopping a printer must always be possible.
  registerPrinterTool(
    server,
    fleet,
    'emergency_stop',
    {
      description:
        'Immediately halt the printer and turn off heaters. Use when something is going wrong; Klipper needs a firmware restart afterwards.',
      annotations: DESTRUCTIVE,
    },
    async (printer) => done(printer, 'printer.emergency_stop', 'Emergency stop sent.'),
  )
}
