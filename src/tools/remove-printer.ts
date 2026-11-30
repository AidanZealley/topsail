import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { errorMessage } from '../moonraker.ts'
import { DESTRUCTIVE, nameField, text } from './shared.ts'

export function registerRemovePrinter(server: McpServer, fleet: Fleet): void {
  server.registerTool('remove_printer', {
    description: "Remove a saved printer from Topsail. Use list_printers to find its ID. It doesn't stop an active print.",
    inputSchema: z.object({ printer: nameField }),
    annotations: DESTRUCTIVE,
  }, ({ printer }) => {
    try {
      const saved = fleet.store.get(printer)
      if (!saved || !fleet.store.remove(saved.id)) return text(`No saved printer named "${printer}".`, true)
      fleet.refresh()
      return text(`Removed "${printer}" from Topsail.`)
    } catch (error) {
      return text(errorMessage(error), true)
    }
  })
}
