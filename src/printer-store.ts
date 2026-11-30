import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type SavedPrinter = { id: string; name: string; url: string }

export class PrinterStore {
  readonly #db: DatabaseSync

  constructor(path = join(homedir(), '.config', 'topsail', 'printers.sqlite')) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.#db = new DatabaseSync(path)
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS printers (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT UNIQUE NOT NULL,
        url TEXT NOT NULL
      ) STRICT;
    `)
  }

  list(): SavedPrinter[] {
    return this.#db.prepare('SELECT id, name, url FROM printers ORDER BY name').all() as SavedPrinter[]
  }

  get(name: string): SavedPrinter | undefined {
    return this.#db.prepare('SELECT id, name, url FROM printers WHERE name = ?').get(name) as SavedPrinter | undefined
  }

  add(name: string, url: string): boolean {
    return this.#db.prepare(
      'INSERT INTO printers (id, name, url) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING',
    ).run(randomUUID(), name, url).changes === 1
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM printers WHERE id = ?').run(id).changes === 1
  }
}
