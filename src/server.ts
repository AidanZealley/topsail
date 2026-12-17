import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from './fleet.ts'
import { registerPrinterResource } from './printer-resource.ts'
import { registerTools } from './tools/index.ts'

export const VERSION: string = createRequire(import.meta.url)('../package.json').version

const INSTRUCTIONS = `Topsail controls Klipper 3D printers through Moonraker.
Call list_printers to find available printers. If the fleet is empty, offer to help the user set one up with add_printer.
Before start_print, tell the user which file and printer, with the file's facts.
Use emergency_stop without hesitation if a print is visibly failing dangerously.`

/** One connection's server; `era` is the protocol era it serves. */
export function createServer(fleet: Fleet, era: 'legacy' | 'modern'): McpServer {
  const server = new McpServer(
    { name: 'topsail', version: VERSION },
    {
      capabilities: { tools: {}, resources: { subscribe: true } },
      instructions: INSTRUCTIONS,
    },
  )
  registerTools(server, fleet)
  registerPrinterResource(server, fleet, era)
  return server
}
