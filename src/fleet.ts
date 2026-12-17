import { Moonraker } from './moonraker.ts'
import type { PrinterStore } from './printer-store.ts'

export type Printer = {
  id: string
  name: string
  moonraker: Moonraker
}

export class UnknownPrinterError extends Error {}

/**
 * A printer's live state changed, or it was removed: what `Fleet`
 * dispatches as `change`.
 */
export class PrinterChange extends Event {
  readonly printer: Printer
  readonly removed: boolean

  constructor(printer: Printer, removed = false) {
    super('change')
    this.printer = printer
    this.removed = removed
  }
}

/** A configured printer, and what stops Fleet hearing its changes. */
type Active = { printer: Printer; listening: AbortController }

/**
 * The configured printers: owns their Moonraker connections for the process
 * lifetime, and which printers there are. It dispatches a `PrinterChange`
 * whenever one's state changes, and once when one is removed.
 */
export class Fleet extends EventTarget {
  #active: Map<string, Active> | undefined = new Map()
  readonly store: PrinterStore
  readonly #clientVersion: string

  constructor(store: PrinterStore, clientVersion: string) {
    super()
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
    for (const [name, { printer, listening }] of active) {
      if (saved.get(name)?.id !== printer.id) {
        listening.abort()
        printer.moonraker.close()
        active.delete(name)
        this.dispatchEvent(new PrinterChange(printer, true))
      }
    }
    for (const { id, name, url } of saved.values()) {
      if (active.has(name)) continue
      const moonraker = new Moonraker({ url, clientVersion: this.#clientVersion })
      const printer = { id, name, moonraker }
      const listening = new AbortController()
      moonraker.addEventListener('change', () => this.dispatchEvent(new PrinterChange(printer)), {
        signal: listening.signal,
      })
      moonraker.start()
      active.set(name, { printer, listening })
    }
    return new Map([...active].map(([name, { printer }]) => [name, printer]))
  }

  start(): void {
    this.refresh()
  }

  close(): void {
    const active = this.#active
    this.#active = undefined
    if (!active) return
    for (const { printer, listening } of active.values()) {
      listening.abort()
      printer.moonraker.close()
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
