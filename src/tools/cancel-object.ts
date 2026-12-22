import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { NO_OBJECTS, printObjects } from './print-objects.ts'
import { DESTRUCTIVE, done, registerPrinterTool, text } from './shared.ts'

export function registerCancelObject(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'cancel_object',
    {
      description:
        "Stop printing one object, such as one that has come loose, and carry on with the rest. It can't be resumed afterwards. First tell the user which object. If it's the last one left, use cancel_print.",
      annotations: DESTRUCTIVE,
      input: { object: z.string().describe('Object name from list_objects.') },
    },
    async (printer, { object }) => {
      // Only names Klipper reported reach G-code, so nothing else can be injected.
      const objects = printObjects(printer)
      if (!objects.length) return text(NO_OBJECTS, true)
      const found = objects.find(({ name }) => name === object)
      if (!found) {
        return text(`No object named "${object}". Objects: ${objects.map(({ name }) => name).join(', ')}.`, true)
      }
      if (found.state === 'cancelled') return text(`${object} was already cancelled.`)
      return done(printer, 'printer.gcode.script', `Cancelled ${object}. The rest carries on.`, {
        script: `EXCLUDE_OBJECT NAME=${object}`,
      })
    },
  )
}
