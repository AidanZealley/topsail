import type { Printer } from '../fleet.ts'

export async function readMacros(printer: Printer) {
  const { status } = await printer.moonraker.call<{
    status: { configfile: { settings: Record<string, { description?: string; gcode?: string }> } }
  }>('printer.objects.query', { objects: { configfile: ['settings'] } })
  const prefix = 'gcode_macro '
  return Object.entries(status.configfile.settings)
    .filter(([section]) => section.startsWith(prefix))
    .map(([section, settings]) => [section.slice(prefix.length).toUpperCase(), settings] as const)
}
