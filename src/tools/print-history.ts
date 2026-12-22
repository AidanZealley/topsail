import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { READ, json, registerPrinterTool } from './shared.ts'

type Job = {
  filename: string
  status: string
  start_time: number
  print_duration: number
  filament_used: number
}

export function registerPrintHistory(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'print_history',
    {
      description:
        'Past prints on a printer, newest first, with how each ended, its print time and filament used. Totals cover every match, not only those listed.',
      annotations: READ,
      input: {
        search: z.string().optional().describe('Only prints whose file path contains this, in any case.'),
        since: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional().describe(
          'Only prints started after this, such as 2026-01-31, taken as UTC, or 2026-01-31T00:00:00+01:00.',
        ),
        limit: z.number().int().min(1).max(50).default(20),
      },
    },
    async (printer, { search = '', since, limit }) => {
      const { jobs } = await printer.moonraker.call<{ jobs: Job[] }>('server.history.list', {
        // 0 is every job: Moonraker can't search, and the totals need them all.
        limit: 0,
        order: 'desc',
        ...(since && { since: Date.parse(since) / 1000 }),
      })
      const matches = jobs.filter((job) => job.filename.toLowerCase().includes(search.toLowerCase()))
      const total = (field: 'print_duration' | 'filament_used') =>
        Math.round(matches.reduce((sum, job) => sum + job[field], 0))
      return json({
        totals: {
          prints: matches.length,
          completed: matches.filter((job) => job.status === 'completed').length,
          printSeconds: total('print_duration'),
          filamentMm: total('filament_used'),
        },
        prints: matches.slice(0, limit).map((job) => ({
          file: job.filename,
          status: job.status,
          started: new Date(job.start_time * 1000).toISOString(),
          printSeconds: Math.round(job.print_duration),
          filamentMm: Math.round(job.filament_used),
        })),
      })
    },
  )
}
