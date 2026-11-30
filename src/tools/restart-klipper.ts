import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { DESTRUCTIVE, done, registerPrinterTool } from './shared.ts'

export function registerRestartKlipper(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'restart_klipper',
    {
      description:
        'Restart Klipper, for example after a shutdown. A firmware restart also resets the MCUs.',
      annotations: DESTRUCTIVE,
      input: { firmware: z.boolean().default(false) },
    },
    async (printer, { firmware }) =>
      done(
        printer,
        firmware ? 'printer.firmware_restart' : 'printer.restart',
        'Restarting.',
      ),
  )
}
