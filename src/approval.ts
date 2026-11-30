import { createHash } from 'node:crypto'
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  type CallToolResult,
  type ClientCapabilities,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Permission } from './permissions.ts'

const approvalSchema = z.object({
  approve: z.boolean().describe('Run this action'),
})

type Envelope = { [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities }

/** What a gated tool does next: run, or return this result instead. */
export type Decision =
  | { type: 'run' }
  | { type: 'return'; result: CallToolResult | InputRequiredResult }

/**
 * Applies a permission to one tool call. `ask` puts the question to the
 * person through MCP elicitation. On a 2026-07-28 connection that's an
 * input-required result the client answers by retrying the call; the SDK
 * turns it into an elicitation request on older connections. Clients that
 * can't elicit get a refusal, never a question the model could answer.
 */
export function decide(
  server: McpServer,
  ctx: ServerContext,
  permission: Permission,
  question: string,
  scope: string,
): Decision {
  switch (permission) {
    case 'allow':
      return { type: 'run' }
    case 'deny':
      return refuse(
        "This action is turned off by Topsail's permissions.",
      )
    case 'ask': {
      const responses = ctx.mcpReq.inputResponses
      const key = 'approval_' + createHash('sha256').update(JSON.stringify([scope, question])).digest('hex')
      if (responses && Object.keys(responses).length > 0) {
        const answer = acceptedContent(responses, key, approvalSchema)
        return answer?.approve
          ? { type: 'run' }
          : refuse('Approval was declined or no longer matches this action.')
      }
      if (!canElicitForm(server, ctx)) {
        return refuse(
          "This action needs the person's approval, but this MCP client can't ask them. Run it from the printer's own interface.",
        )
      }
      return {
        type: 'return',
        result: inputRequired({
          inputRequests: {
            [key]: inputRequired.elicit({
              message: question,
              requestedSchema: approvalSchema,
            }),
          },
        }),
      }
    }
  }
}

function refuse(text: string): Decision {
  return {
    type: 'return',
    result: { content: [{ type: 'text', text }], isError: true },
  }
}

export function canElicitForm(server: McpServer, ctx: ServerContext): boolean {
  // Current requests carry capabilities in the envelope. Legacy clients advertise
  // them during initialization and used an empty elicitation object for forms.
  const capabilities =
    (ctx.mcpReq.envelope as Envelope | undefined)?.[CLIENT_CAPABILITIES_META_KEY] ??
    server.server.getClientCapabilities()
  const elicitation = capabilities?.elicitation
  return !!elicitation && ('form' in elicitation || Object.keys(elicitation).length === 0)
}
