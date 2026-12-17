import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet, Printer } from '../fleet.ts'
import { describeLink } from '../moonraker.ts'
import { READ, heaterNames, json, registerPrinterTool } from './shared.ts'

export function registerPrinterStatus(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'printer_status',
    {
      description:
        "Live status of one printer: print state, file, progress, temperatures, position and Klipper's message.",
      annotations: READ,
    },
    async (printer) => json(status(printer)),
  )
}

/** One printer's live status: what `printer_status` returns and its resource holds. */
export function status(printer: Printer) {
  const { link, objects } = printer.moonraker
  const name = printer.name
  if (link.type !== 'online' || link.klippy !== 'ready') {
    return { printer: name, connection: describeLink(link) }
  }
  const stats = objects.print_stats ?? {}
  return {
    printer: name,
    connection: 'ready',
    state: stats.state,
    file: stats.filename || undefined,
    progress: objects.virtual_sdcard?.progress,
    printSeconds: stats.print_duration,
    filamentMm: stats.filament_used,
    temperatures: Object.fromEntries(
      heaterNames(printer).map((heater) => [
        heater,
        { actual: objects[heater]?.temperature, target: objects[heater]?.target },
      ]),
    ),
    position: objects.toolhead?.position,
    homedAxes: objects.toolhead?.homed_axes,
    message:
      objects.display_status?.message || stats.message || undefined,
  }
}
