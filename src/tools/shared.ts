import type { CallToolResult, InputRequiredResult, McpServer, ServerContext, ToolAnnotations } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { decide } from '../approval.ts'
import type { Fleet, Printer } from '../fleet.ts'
import { errorMessage } from '../moonraker.ts'
import type { Permission, Permissions } from '../permissions.ts'

export type Result = CallToolResult | InputRequiredResult

export const printerArg = z
  .string()
  .optional()
  .describe('Printer name from list_printers. Optional when only one is configured.')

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

/** A tool whose printer must be reachable, optionally behind a gate. */
export function registerPrinterTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  fleet: Fleet,
  name: string,
  config: {
    description: string
    annotations: ToolAnnotations
    input?: Shape
    /** `question` returns what to ask the person, or undefined when this call needs no permission. */
    gate?: {
      permission: (permissions: Permissions) => Permission
      question: (printer: Printer, args: z.infer<z.ZodObject<Shape>>) => string | undefined | Promise<string>
    }
  },
  run: (printer: Printer, args: z.infer<z.ZodObject<Shape>>) => Promise<Result>,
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
    async (input, ctx: ServerContext) => {
      const args = input as { printer?: string } & z.infer<z.ZodObject<Shape>>
      try {
        const printer = fleet.get(args.printer)
        const question = await config.gate?.question(printer, args)
        if (config.gate && question !== undefined) {
          const decision = decide(
            server,
            ctx,
            config.gate.permission(printer.config.permissions),
            question,
            printer.id,
          )
          if (decision.type === 'return') {
            return decision.result
          }
        }
        return await run(printer, args)
      } catch (error) {
        return { content: [{ type: 'text', text: errorMessage(error) }], isError: true }
      }
    },
  )
}

export function heaterNames(printer: Printer): string[] {
  const heaters = printer.moonraker.objects.heaters?.available_heaters
  return Array.isArray(heaters) ? heaters : []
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

export function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2))
}
