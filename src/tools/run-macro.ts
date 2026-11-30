import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { decide } from '../approval.ts'
import type { Fleet } from '../fleet.ts'
import { errorMessage } from '../moonraker.ts'
import { readMacros } from './macros.ts'
import { DESTRUCTIVE, printerArg, text, type Result } from './shared.ts'

export function registerRunMacro(server: McpServer, fleet: Fleet): void {
  server.registerTool('run_macro', {
    description: 'Run an existing public Klipper macro after the user approves. Use list_macros to find its name and parameters.',
    annotations: DESTRUCTIVE,
    inputSchema: z.object({
      printer: printerArg,
      name: z.string().regex(/^[a-z][a-z0-9_]*$/i).describe('Public macro name from list_macros.'),
      params: z.record(
        z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
        z.union([z.number(), z.string().regex(/^[a-z0-9_.+,:\/-]+$/i)]),
      ).optional().describe('Uppercase parameter names with numbers or single-token strings.'),
    }),
  }, async ({ printer: printerName, name, params }, ctx): Promise<Result> => {
    try {
      const printer = fleet.get(printerName)
      const macroName = name.toUpperCase()
      const macro = (await readMacros(printer)).find(([loaded]) => loaded === macroName)
      if (!macro) return text(`No public macro named "${macroName}" on ${printer.config.name}.`, true)

      const args = Object.entries(params ?? {}).sort(([a], [b]) => a.localeCompare(b))
      const command = [macroName, ...args.map(([key, value]) => `${key}=${value}`)].join(' ')
      const decision = decide(
        server, ctx, 'ask',
        `Run this Klipper macro on ${printer.config.name}?\n\n${command}`,
        JSON.stringify([printer.id, macro[1].gcode]),
      )
      if (decision.type === 'return') return decision.result

      await printer.moonraker.call('printer.gcode.script', { script: command }, 300_000)
      return text(`Ran ${macroName} on ${printer.config.name}.`)
    } catch (error) {
      return text(errorMessage(error), true)
    }
  })
}
