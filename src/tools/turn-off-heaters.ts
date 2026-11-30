import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { CONTROL, done, registerPrinterTool } from './shared.ts'

export function registerTurnOffHeaters(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'turn_off_heaters',
    {
      description:
        "Turn off every heater. A print in progress will fail. It waits for the command Klipper is running, such as heating up: use emergency_stop if it can't wait.",
      annotations: CONTROL,
    },
    async (printer) =>
      done(printer, 'printer.gcode.script', 'Turned off every heater.', { script: 'TURN_OFF_HEATERS' }),
  )
}
