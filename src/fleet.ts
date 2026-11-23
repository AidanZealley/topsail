import type { PrinterConfig } from './config.ts'
import { Moonraker } from './moonraker.ts'

export type Printer = {
  config: PrinterConfig
  moonraker: Moonraker
}

export class UnknownPrinterError extends Error {}

/** The configured printers: owns their Moonraker connections for the process lifetime. */
export class Fleet {
  readonly printers: ReadonlyMap<string, Printer>

  constructor(configs: PrinterConfig[], clientVersion: string) {
    this.printers = new Map(
      configs.map((config) => [
        config.name,
        {
          config,
          moonraker: new Moonraker({
            url: config.url,
            apiKey: config.apiKey,
            clientVersion,
          }),
        },
      ]),
    )
  }

  start(): void {
    for (const { moonraker } of this.printers.values()) {
      moonraker.start()
    }
  }

  close(): void {
    for (const { moonraker } of this.printers.values()) {
      moonraker.close()
    }
  }

  /** Finds a printer by name; the name is optional when there's only one. */
  get(name: string | undefined): Printer {
    if (name === undefined && this.printers.size === 1) {
      return this.printers.values().next().value!
    }
    const printer = name === undefined ? undefined : this.printers.get(name)
    if (!printer) {
      const names = [...this.printers.keys()].join(', ')
      throw new UnknownPrinterError(
        name === undefined
          ? `Name a printer: ${names}.`
          : `No printer named "${name}". Printers: ${names}.`,
      )
    }
    return printer
  }
}
