import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { READ, json, registerPrinterTool } from './shared.ts'

export function registerListFiles(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'list_files',
    {
      description: 'List G-code files on the printer, newest first.',
      annotations: READ,
      input: {
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async (printer, { limit }) => {
      const files = await printer.moonraker.call<
        { path: string; modified: number; size: number }[]
      >('server.files.list', { root: 'gcodes' })
      return json(
        files
          .toSorted((a, b) => b.modified - a.modified)
          .slice(0, limit)
          .map((file) => ({
            path: file.path,
            size: file.size,
            modified: new Date(file.modified * 1000).toISOString(),
          })),
      )
    },
  )
}
