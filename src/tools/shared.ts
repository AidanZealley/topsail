import type { CallToolResult, ImageContent, McpServer, ToolAnnotations } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet, Printer } from '../fleet.ts'
import { errorMessage } from '../moonraker.ts'

export const printerArg = z
  .string()
  .optional()
  .describe('Printer name from list_printers. Optional when only one is configured.')

// Topsail never asks before an action: the client does, or not, as its person
// set it. These say which deserve it. Pausing, turning off heaters and the
// emergency stop are CONTROL, so a client that asks before destructive tools
// never delays them.
export const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false }
export const CONTROL: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
}
export const DESTRUCTIVE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
}

const printerNameRules = 'Use 1–32 lowercase letters, digits, hyphens or underscores. Start with a letter or digit.'
export const printerNameInput = z.string().describe(`Short printer ID. ${printerNameRules}`)
export const nameField = printerNameInput.regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, printerNameRules)

/** A tool for one printer, which the caller may leave out when there's only one. */
export function registerPrinterTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  fleet: Fleet,
  name: string,
  config: {
    description: string
    annotations: ToolAnnotations
    input?: Shape
  },
  run: (printer: Printer, args: z.infer<z.ZodObject<Shape>>) => Promise<CallToolResult>,
): void {
  const inputSchema = z
    .object({ printer: printerArg })
    .extend(config.input ?? ({} as Shape))
  server.registerTool(
    name,
    {
      description: config.description,
      annotations: config.annotations,
      inputSchema,
    },
    async (input) => {
      const args = input as { printer?: string } & z.infer<z.ZodObject<Shape>>
      try {
        return await run(fleet.get(args.printer), args)
      } catch (error) {
        return text(errorMessage(error), true)
      }
    },
  )
}

export function heaterNames(printer: Printer): string[] {
  return names(printer.moonraker.objects.heaters?.available_heaters)
}

/** Everything with a temperature, heaters included. */
export function sensorNames(printer: Printer): string[] {
  return names(printer.moonraker.objects.heaters?.available_sensors)
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value : [])

/** Whether a print is under way, paused or not. */
export function isPrinting(printer: Printer): boolean {
  return ['printing', 'paused'].includes(String(printer.moonraker.objects.print_stats?.state))
}

export async function done(
  printer: Printer,
  method: string,
  message: string,
  params?: Record<string, unknown>,
): Promise<CallToolResult> {
  await printer.moonraker.call(method, params)
  return text(message)
}

export function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: value }], isError }
}

/** A picture for the person as well as the model, which a client may show them. */
export function picture(bytes: Uint8Array, mimeType: string): ImageContent {
  return {
    type: 'image',
    mimeType,
    data: Buffer.from(bytes).toString('base64'),
    annotations: { audience: ['user', 'assistant'] },
  }
}

export function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2))
}
