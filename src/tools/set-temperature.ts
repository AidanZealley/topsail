import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { CONTROL, heaterNames, registerPrinterTool, text } from './shared.ts'

export function registerSetTemperature(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'set_temperature',
    {
      description:
        "Set a heater's target temperature in °C, such as to preheat or cool down. 0 turns it off. Klipper refuses targets above the heater's max_temp. Doesn't wait to reach the target; check printer_status.",
      annotations: CONTROL,
      input: {
        heater: z
          .string()
          .describe('Heater name from printer_status, such as extruder or heater_bed.'),
        target: z.number().min(0).max(500),
      },
      gate: {
        permission: (permissions) => permissions.heat,
        question: (p, { heater, target }) =>
          target === 0 ? undefined : `Heat ${heater} on ${p.config.name} to ${target}°C?`,
      },
    },
    async (printer, { heater, target }) => {
      // Only names Klipper reported reach G-code, so nothing else can be injected.
      const heaters = heaterNames(printer)
      if (!heaters.includes(heater)) {
        return text(`No heater named "${heater}". Heaters: ${heaters.join(', ') || 'none'}.`, true)
      }
      await printer.moonraker.call('printer.gcode.script', {
        // `heater_generic chamber` is addressed as `chamber`.
        script: `SET_HEATER_TEMPERATURE HEATER=${heater.split(' ').at(-1)} TARGET=${target}`,
      })
      return text(target === 0 ? `Turned ${heater} off.` : `Heating ${heater} to ${target}°C.`)
    },
  )
}
