import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { printFacts } from '../print-facts.ts'
import { READ, json, registerPrinterTool } from './shared.ts'

export function registerListFiles(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'list_files',
    {
      description: 'List G-code files on the printer, newest first, with what the slicer recorded about each: material, temperatures, height and time.',
      annotations: READ,
      input: {
        search: z.string().optional().describe('Only files whose path contains this, in any case.'),
        limit: z.number().int().min(1).max(50).default(20),
      },
    },
    async (printer, { search = '', limit }) => {
      const files = await printer.moonraker.call<
        { path: string; modified: number; size: number }[]
      >('server.files.list', { root: 'gcodes' })
      const listed = files
        .filter((file) => file.path.toLowerCase().includes(search.toLowerCase()))
        .toSorted((a, b) => b.modified - a.modified)
        .slice(0, limit)
      return json(
        await Promise.all(
          listed.map(async (file) => ({
            path: file.path,
            size: file.size,
            modified: new Date(file.modified * 1000).toISOString(),
            facts: await printFacts(printer.moonraker, file.path),
          })),
        ),
      )
    },
  )
}
