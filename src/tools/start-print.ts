import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { DESTRUCTIVE, done, registerPrinterTool } from './shared.ts'

export function registerStartPrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'start_print',
    {
      description:
        'Start printing a G-code file from list_files or upload_gcode. Check the bed is clear with webcam_snapshot first when a webcam exists.',
      annotations: DESTRUCTIVE,
      input: { filename: z.string().min(1).describe('Path from list_files or filename from upload_gcode.') },
      gate: {
        permission: (permissions) => permissions.start_print,
        question: (p, { filename }) =>
          `Start printing ${filename} on ${p.config.name}? Make sure the bed is clear.`,
      },
    },
    async (printer, { filename }) =>
      done(printer, 'printer.print.start', `Started ${filename}.`, { filename }),
  )
}
