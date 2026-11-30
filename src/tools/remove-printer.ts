import { acceptedContent, inputRequired, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { canElicitForm } from '../approval.ts'
import type { Fleet } from '../fleet.ts'
import { errorMessage } from '../moonraker.ts'
import { nameField, text } from './shared.ts'

export function registerRemovePrinter(server: McpServer, fleet: Fleet): void {
  const store = fleet.store

  server.registerTool('remove_printer', {
    description: 'Remove a saved printer from Topsail after the user types its exact printer ID in a confirmation form. Use list_printers to find the ID.',
    inputSchema: z.object({ printer: nameField }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, ({ printer }, ctx) => {
    if (!canElicitForm(server, ctx)) {
      return text('Removing a printer requires an MCP client that can show a confirmation form.', true)
    }
    try {
      const saved = store.get(printer)
      if (!saved) return text(`No saved printer named "${printer}".`, true)

      // Bind the reply to this row across MCP retries, including across processes.
      const key = `remove_${saved.id}`
      const responses = ctx.mcpReq.inputResponses
      if (!responses || Object.keys(responses).length === 0) {
        return inputRequired({
          inputRequests: {
            [key]: inputRequired.elicit({
              message: `To remove "${printer}" from Topsail, type its exact printer ID: ${printer}`,
              requestedSchema: confirmation,
            }),
          },
        })
      }

      const answer = acceptedContent(responses, key, confirmation)
      if (answer?.printer !== printer || !store.remove(saved.id)) {
        return text('Printer removal cancelled. The confirmation did not match the current printer.', true)
      }
      fleet.refresh()
      return text(`Removed "${printer}" from Topsail.`)
    } catch (error) {
      return text(errorMessage(error), true)
    }
  })
}

const confirmation = z.object({ printer: z.string().describe('Type the exact printer ID shown in the prompt.') })
