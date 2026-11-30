import { permissionsSchema, type Permissions } from './permissions.ts'
import { Moonraker } from './moonraker.ts'
import type { PrinterStore } from './printer-store.ts'

export type Printer = {
  id: string
  config: { name: string; permissions: Permissions }
  moonraker: Moonraker
}

export class UnknownPrinterError extends Error {}

/** The configured printers: owns their Moonraker connections for the process lifetime. */
export class Fleet {
  #active: Map<string, Printer> | undefined = new Map()
  readonly store: PrinterStore
  readonly #clientVersion: string

  constructor(store: PrinterStore, clientVersion: string) {
    this.store = store
    this.#clientVersion = clientVersion
  }

  get printers(): ReadonlyMap<string, Printer> {
    return this.refresh()
  }

  refresh(): ReadonlyMap<string, Printer> {
    const active = this.#active
    if (!active) throw new Error('Topsail has shut down.')
    const saved = new Map(this.store.list().map((printer) => [printer.name, printer]))
    for (const [name, printer] of active) {
      if (saved.get(name)?.id !== printer.id) {
        printer.moonraker.close()
        active.delete(name)
      }
    }
    for (const { id, name, url } of saved.values()) {
      if (active.has(name)) continue
      const moonraker = new Moonraker({ url, clientVersion: this.#clientVersion })
      moonraker.start()
      active.set(name, { id, config: { name, permissions: permissionsSchema.parse({}) }, moonraker })
    }
    return active
  }

  start(): void {
    this.refresh()
  }

  close(): void {
    const active = this.#active
    this.#active = undefined
    if (!active) return
    for (const { moonraker } of active.values()) {
      moonraker.close()
    }
  }

  /** Finds a printer by name; the name is optional when there's only one. */
  get(name: string | undefined): Printer {
    const printers = this.printers
    if (name === undefined && printers.size === 1) {
      return printers.values().next().value!
    }
    const printer = name === undefined ? undefined : printers.get(name)
    if (!printer) {
      if (printers.size === 0) throw new UnknownPrinterError('No printers configured. Use add_printer to set one up.')
      const names = [...printers.keys()].join(', ')
      throw new UnknownPrinterError(
        name === undefined
          ? `Name a printer: ${names}.`
          : `No printer named "${name}". Printers: ${names}.`,
      )
    }
    return printer
  }
}
