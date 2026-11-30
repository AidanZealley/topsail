import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from './fleet.ts'
import { registerTools } from './tools/index.ts'

export const VERSION: string = createRequire(import.meta.url)('../package.json').version

const INSTRUCTIONS = `Topsail controls Klipper 3D printers through Moonraker.
Call list_printers to find available printers. If the fleet is empty, offer to help the user set one up with add_printer.
Use emergency_stop without hesitation if a print is visibly failing dangerously.`

export function createServer(fleet: Fleet): McpServer {
  const server = new McpServer(
    { name: 'topsail', version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  )
  registerTools(server, fleet)
  return server
}
