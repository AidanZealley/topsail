import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { readMacros } from './macros.ts'
import { READ, json, registerPrinterTool } from './shared.ts'

export function registerListMacros(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'list_macros',
    {
      description:
        "List the printer's G-code macros with their descriptions and the parameters they read. Macros starting with _ are internal and hidden unless asked for.",
      annotations: READ,
      input: { include_internal: z.boolean().default(false) },
    },
    async (printer, { include_internal }) => {
      const macros = (await readMacros(printer))
        .map(([name, settings]) => ({
          name,
          // Klipper's placeholder for macros without one.
          description: settings.description === 'G-Code macro' ? undefined : settings.description,
          params: [
            ...new Set(
              [...(settings.gcode ?? '').matchAll(/params\.(\w+)|params\[['"](\w+)['"]\]/gi)].map(
                (match) => (match[1] ?? match[2]!).toUpperCase(),
              ),
            ),
          ],
        }))
        .filter((macro) => include_internal || !macro.name.startsWith('_'))
        .toSorted((a, b) => a.name.localeCompare(b.name))
      return json(macros)
    },
  )
}
