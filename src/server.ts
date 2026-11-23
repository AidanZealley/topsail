import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from './fleet.ts'
import { registerTools } from './tools.ts'

export const VERSION: string = createRequire(import.meta.url)('../package.json').version

const INSTRUCTIONS = `Topsail controls Klipper 3D printers through Moonraker.
Call list_printers first when more than one printer may be configured.
Use emergency_stop without hesitation if a print is visibly failing dangerously.`

/**
 * A fresh MCP server over the shared fleet. The SDK builds one per HTTP
 * request or stdio connection; printer state lives in the fleet, not here.
 */
export function createServer(fleet: Fleet): McpServer {
  const server = new McpServer(
    { name: 'topsail', version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  )
  registerTools(server, fleet)
  return server
}
