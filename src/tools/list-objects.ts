import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { NO_OBJECTS, printObjects } from './print-objects.ts'
import { READ, json, registerPrinterTool, text } from './shared.ts'

export function registerListObjects(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'list_objects',
    {
      description:
        "List the objects in the current print, with each one's centre on the bed in mm and whether it's been cancelled. Use it to find the name cancel_object needs.",
      annotations: READ,
    },
    async (printer) => {
      const objects = printObjects(printer)
      return objects.length ? json(objects) : text(NO_OBJECTS)
    },
  )
}
