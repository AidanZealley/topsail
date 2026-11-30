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
import type { Permission, Permissions } from './config.ts'

const approvalSchema = z.object({
  approve: z.boolean().describe('Run this action'),
})

type Envelope = { [CLIENT_CAPABILITIES_META_KEY]?: ClientCapabilities }

/** Raw G-code can perform any gated action, including through macros. */
export function gcodePermission(permissions: Permissions): Permission {
  const values = Object.values(permissions)
  if (values.includes('deny')) return 'deny'
  if (values.includes('ask')) return 'ask'
  return 'allow'
}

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
): Decision {
  switch (permission) {
    case 'allow':
      return { type: 'run' }
    case 'deny':
      return refuse(
        "This action is turned off for this printer in Topsail's config.",
      )
    case 'ask': {
      const responses = ctx.mcpReq.inputResponses
      if (responses?.approval !== undefined) {
        const answer = acceptedContent(responses, 'approval', approvalSchema)
        return answer?.approve
          ? { type: 'run' }
          : refuse('The person declined this action.')
      }
      // A 2026-07-28 request carries the client's capabilities itself; the
      // old accessor is only filled in on 2025 connections and over HTTP.
      const capabilities =
        // The SDK types the envelope as {}, so its key is read through a cast.
        (ctx.mcpReq.envelope as Envelope | undefined)?.[CLIENT_CAPABILITIES_META_KEY] ??
        server.server.getClientCapabilities()
      if (!capabilities?.elicitation) {
        return refuse(
          "This action needs the person's approval, but this MCP client can't ask them. Run it from the printer's own interface, or set its permission to allow in Topsail's config.",
        )
      }
      return {
        type: 'return',
        result: inputRequired({
          inputRequests: {
            approval: inputRequired.elicit({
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
