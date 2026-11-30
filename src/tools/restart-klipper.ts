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
      gate: {
        permission: (permissions) => permissions.restart,
        question: (p, { firmware }) =>
          `${firmware ? 'Firmware restart' : 'Restart'} Klipper on ${p.config.name}?`,
      },
    },
    async (printer, { firmware }) =>
      done(
        printer,
        firmware ? 'printer.firmware_restart' : 'printer.restart',
        'Restarting.',
      ),
  )
}
