import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { readMacros } from './macros.ts'
import { DESTRUCTIVE, registerPrinterTool, text } from './shared.ts'

export function registerRunMacro(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'run_macro',
    {
      description: 'Run an existing public Klipper macro. Use list_macros to find its name and parameters.',
      annotations: DESTRUCTIVE,
      input: {
        name: z.string().regex(/^[a-z][a-z0-9_]*$/i).describe('Public macro name from list_macros.'),
        params: z.record(
          z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
          z.union([z.number(), z.string().regex(/^[a-z0-9_.+,:\/-]+$/i)]),
        ).optional().describe('Uppercase parameter names with numbers or single-token strings.'),
      },
    },
    async (printer, { name, params }) => {
      const macroName = name.toUpperCase()
      if (!(await readMacros(printer)).some(([loaded]) => loaded === macroName)) {
        return text(`No public macro named "${macroName}" on ${printer.name}.`, true)
      }
      const args = Object.entries(params ?? {}).map(([key, value]) => `${key}=${value}`)
      await printer.moonraker.call('printer.gcode.script', { script: [macroName, ...args].join(' ') }, 300_000)
      return text(`Ran ${macroName} on ${printer.name}.`)
    },
  )
}
