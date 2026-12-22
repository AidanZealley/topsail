import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet, Printer } from '../fleet.ts'
import { FAN, FILAMENT_SENSOR, describeLink } from '../moonraker.ts'
import { READ, isPrinting, json, registerPrinterTool, sensorNames } from './shared.ts'

export function registerPrinterStatus(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'printer_status',
    {
      description:
        "Live status of one printer: print state, file, progress, layer, estimated time left, every temperature sensor (chamber included, if it has one), fans, filament sensors, position and Klipper's message. A sensor that isn't listed isn't configured in Klipper.",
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
  const layers = stats.info as { current_layer?: number | null; total_layer?: number | null } | undefined
  const matching = (pattern: RegExp) =>
    Object.entries(objects).filter(([object]) => pattern.test(object))
  return {
    printer: name,
    connection: 'ready',
    state: stats.state,
    file: stats.filename || undefined,
    progress: objects.virtual_sdcard?.progress,
    // Only known if the slicer reports layers.
    layer: layers?.total_layer
      ? { current: layers.current_layer, total: layers.total_layer }
      : undefined,
    printSeconds: stats.print_duration,
    estimatedSecondsLeft: isPrinting(printer)
      ? secondsLeft(objects.virtual_sdcard?.progress, stats.print_duration)
      : undefined,
    filamentMm: stats.filament_used,
    temperatures: Object.fromEntries(
      sensorNames(printer).map((sensor) => [
        sensor,
        { actual: tenths(objects[sensor]?.temperature), target: objects[sensor]?.target },
      ]),
    ),
    fans: Object.fromEntries(
      matching(FAN).map(([fan, { speed, rpm }]) => [
        fan,
        // Without a tachometer, there's no rpm.
        { speed, rpm: typeof rpm === 'number' ? Math.round(rpm) : undefined },
      ]),
    ),
    filamentSensors: Object.fromEntries(
      matching(FILAMENT_SENSOR).map(([sensor, { enabled, filament_detected }]) => [
        sensor,
        { enabled, filamentDetected: filament_detected },
      ]),
    ),
    position: objects.toolhead?.position,
    homedAxes: objects.toolhead?.homed_axes,
    message:
      objects.display_status?.message || stats.message || undefined,
  }
}

/** Steadies a reading, so sensor noise alone is rarely news to subscribers. */
function tenths(value: unknown): number | undefined {
  return typeof value === 'number' ? Math.round(value * 10) / 10 : undefined
}

/** Time left if the rest of the file prints as fast as what's done; too early to tell under 5%. */
function secondsLeft(progress: unknown, printSeconds: unknown): number | undefined {
  if (typeof progress !== 'number' || typeof printSeconds !== 'number' || progress < 0.05) {
    return undefined
  }
  return Math.round((printSeconds * (1 - progress)) / progress)
}
