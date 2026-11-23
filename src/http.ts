import { randomUUID, timingSafeEqual } from 'node:crypto'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import {
  localhostHostValidation,
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  toWebRequest,
} from '@modelcontextprotocol/node'
import { createMcpHandler, isLegacyRequest } from '@modelcontextprotocol/server'
import type { Fleet } from './fleet.ts'
import { createServer } from './server.ts'

export type HttpOptions = {
  host: string
  port: number
  /** Required unless `host` is loopback. */
  token?: string
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

/**
 * Serves MCP at `/mcp` over Streamable HTTP.
 *
 * 2026-07-28 clients are served statelessly by the SDK. 2025-era clients get
 * a session each, because asking the person mid-call (elicitation) needs the
 * answer to reach the same server that asked; the SDK's stateless 2025
 * fallback can't do that.
 */
export function serveHttp(fleet: Fleet, options: HttpOptions): Promise<Server> {
  const loopback = LOOPBACK.has(options.host)
  if (!options.token && !loopback) {
    throw new Error(
      'Set TOPSAIL_TOKEN to serve beyond this machine: anyone who reaches Topsail controls your printers.',
    )
  }
  const modern = toNodeHandler(
    createMcpHandler(() => createServer(fleet), { legacy: 'reject' }),
  )
  const legacy = legacySessions(fleet)
  // Without a token, only accept requests addressed to localhost, which blocks DNS rebinding.
  const validHost = options.token ? undefined : localhostHostValidation()
  const expected = options.token
    ? Buffer.from(`Bearer ${options.token}`)
    : undefined

  async function route(req: IncomingMessage, res: ServerResponse) {
    if (new URL(req.url ?? '/', 'http://topsail').pathname !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    if (validHost && !validHost(req, res)) {
      return
    }
    if (expected) {
      const given = Buffer.from(req.headers.authorization ?? '')
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
        return
      }
    }
    if (req.method !== 'POST') {
      // Only 2025-era sessions use GET (notification stream) and DELETE (end session).
      await (req.headers['mcp-session-id'] ? legacy(req, res) : modern(req, res))
      return
    }
    const request = await toWebRequest(req)
    const body: unknown = await request.clone().json().catch(() => undefined)
    if (body === undefined) {
      res.writeHead(400).end('Expected a JSON body.')
      return
    }
    await ((await isLegacyRequest(request, body))
      ? legacy(req, res, body)
      : modern(req, res, body))
  }

  const server = createHttpServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      console.error(error)
      if (!res.headersSent) {
        res.writeHead(500).end()
      }
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => resolve(server))
  })
}

/** One MCP server per 2025-era session, keyed by its `Mcp-Session-Id`. */
function legacySessions(fleet: Fleet) {
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>()

  return async (req: IncomingMessage, res: ServerResponse, body?: unknown) => {
    const id = req.headers['mcp-session-id']
    if (typeof id === 'string') {
      const transport = sessions.get(id)
      if (!transport) {
        // Tells the client to start a new session, such as after a restart.
        res.writeHead(404).end()
        return
      }
      await transport.handleRequest(req, res, body)
      return
    }
    const transport: NodeStreamableHTTPServerTransport =
      new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, transport)
        },
        onsessionclosed: (sessionId) => {
          sessions.delete(sessionId)
        },
      })
    await createServer(fleet).connect(transport)
    await transport.handleRequest(req, res, body)
  }
}
