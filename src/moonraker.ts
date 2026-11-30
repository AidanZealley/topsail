import { createHash } from 'node:crypto'
/**
 * One printer's Moonraker connection: the single owner of its live state.
 *
 * It keeps a websocket open, subscribes to Klipper's printer objects and
 * merges every status update, so tools read current state without polling.
 */

export type KlippyState =
  | 'ready'
  | 'startup'
  | 'shutdown'
  | 'error'
  | 'disconnected'

/** Where the connection stands, as one value. */
export type Link =
  | { type: 'connecting' }
  | { type: 'offline'; error: string }
  | { type: 'online'; klippy: KlippyState; message?: string }

/** Klipper objects to keep current; `null` means every field. */
const SUBSCRIBED_OBJECTS = {
  webhooks: null,
  print_stats: null,
  virtual_sdcard: ['progress', 'is_active', 'file_position'],
  display_status: null,
  idle_timeout: ['state'],
  toolhead: ['position', 'homed_axes'],
  heaters: ['available_heaters'],
}

const HEATER_FIELDS = ['temperature', 'target']

export type PrinterObjects = Record<string, Record<string, unknown>>

const CALL_TIMEOUT_MS = 30_000
const MAX_RETRY_MS = 30_000

export class MoonrakerError extends Error {}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

type RpcMessage = {
  id?: number
  result?: unknown
  error?: { message?: string }
  method?: string
  params?: unknown[]
}

export class Moonraker {
  link: Link = { type: 'connecting' }
  /** Current Klipper object state; empty unless Klipper is ready. */
  objects: PrinterObjects = {}

  readonly url: string
  readonly #clientVersion: string
  #socket: WebSocket | undefined
  #pending = new Map<number, Pending>()
  #nextId = 1
  #retries = 0
  #retryTimer: NodeJS.Timeout | undefined
  #closed = false

  constructor(options: { url: string; clientVersion: string }) {
    this.url = options.url
    this.#clientVersion = options.clientVersion
  }

  start(): void {
    this.#connect()
  }

  close(): void {
    this.#closed = true
    clearTimeout(this.#retryTimer)
    this.#socket?.close()
  }

  /** Calls a Moonraker JSON-RPC method on the open connection. */
  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = CALL_TIMEOUT_MS,
  ): Promise<T> {
    const socket = this.#socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new MoonrakerError(`Moonraker isn't connected (${describeLink(this.link)}).`),
      )
    }
    const id = this.#nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new MoonrakerError(`${method} timed out.`))
      }, timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      socket.send(JSON.stringify({ jsonrpc: '2.0', method, params, id }))
    })
  }

  /** Stores screened bytes in the Moonraker G-code directory. */
  async uploadGcode(filename: string, bytes: Uint8Array<ArrayBuffer>): Promise<{ filename: string; checksum: string }> {
    const checksum = createHash('sha256').update(bytes).digest('hex')
    const form = new FormData()
    form.set('root', 'gcodes')
    form.set('print', 'false')
    form.set('checksum', checksum)
    form.set('file', new Blob([bytes]), filename)
    const response = await fetch(new URL('/server/files/upload', this.url), {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new MoonrakerError(`Moonraker returned HTTP ${response.status}.`)
    }
    const result = await response.json() as {
      item?: { root?: string; path?: string; size?: number }
      print_started?: boolean
      print_queued?: boolean
    }
    if (result.print_started === true || result.print_queued === true) {
      throw new MoonrakerError('Moonraker reported a print started or queued after a storage-only upload.')
    }
    if (result.item?.root !== 'gcodes' || result.item.path !== filename ||
        result.item.size !== bytes.length || typeof result.print_started !== 'boolean' ||
        typeof result.print_queued !== 'boolean') {
      throw new MoonrakerError('Unexpected upload response from Moonraker.')
    }
    return { filename: result.item.path, checksum }
  }

  #connect(): void {
    const url = new URL('/websocket', this.url)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    this.#socket = socket
    this.link = { type: 'connecting' }

    socket.onopen = () => {
      this.#retries = 0
      void this.#handshake(socket)
    }
    socket.onmessage = (event) => {
      this.#receive(JSON.parse(String(event.data)) as RpcMessage)
    }
    socket.onclose = () => {
      for (const pending of this.#pending.values()) {
        pending.reject(new MoonrakerError('Moonraker disconnected.'))
      }
      this.#pending.clear()
      this.objects = {}
      if (this.link.type !== 'offline') {
        this.link = { type: 'offline', error: "Can't reach Moonraker." }
      }
      if (!this.#closed) {
        const delay = Math.min(1000 * 2 ** this.#retries++, MAX_RETRY_MS)
        this.#retryTimer = setTimeout(() => this.#connect(), delay)
      }
    }
  }

  async #handshake(socket: WebSocket): Promise<void> {
    try {
      await this.call('server.connection.identify', {
        client_name: 'topsail',
        version: this.#clientVersion,
        type: 'other',
        url: 'https://github.com/AidanZealley/topsail',
      })
      await this.#syncKlippy()
    } catch (error) {
      this.link = { type: 'offline', error: errorMessage(error) }
      socket.close()
    }
  }

  /** Reads Klippy's state and, once it's ready, subscribes to its objects. */
  async #syncKlippy(): Promise<void> {
    const info = await this.call<{ klippy_state: KlippyState }>('server.info')
    if (info.klippy_state !== 'ready') {
      this.objects = {}
      this.link = {
        type: 'online',
        klippy: info.klippy_state,
        message: await this.#klippyMessage(),
      }
      return
    }
    // Heaters vary by printer (extruder1, a chamber heater), so ask which exist first.
    const heaters = await this.call<{
      status: { heaters?: { available_heaters?: string[] } }
    }>('printer.objects.query', { objects: { heaters: ['available_heaters'] } })
    const { status } = await this.call<{ status: PrinterObjects }>(
      'printer.objects.subscribe',
      {
        objects: {
          ...SUBSCRIBED_OBJECTS,
          ...Object.fromEntries(
            (heaters.status.heaters?.available_heaters ?? []).map((name) => [
              name,
              HEATER_FIELDS,
            ]),
          ),
        },
      },
    )
    this.objects = status
    this.link = { type: 'online', klippy: 'ready' }
  }

  async #klippyMessage(): Promise<string | undefined> {
    try {
      const info = await this.call<{ state_message?: string }>('printer.info')
      return info.state_message
    } catch {
      return undefined
    }
  }

  #receive(message: RpcMessage): void {
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id)
      this.#pending.delete(message.id)
      if (message.error) {
        pending?.reject(
          new MoonrakerError(message.error.message ?? 'Moonraker returned an error.'),
        )
      } else {
        pending?.resolve(message.result)
      }
      return
    }
    switch (message.method) {
      case 'notify_status_update': {
        const changes = (message.params?.[0] ?? {}) as PrinterObjects
        for (const [name, fields] of Object.entries(changes)) {
          this.objects[name] = { ...this.objects[name], ...fields }
        }
        return
      }
      case 'notify_klippy_disconnected':
        this.objects = {}
        this.link = { type: 'online', klippy: 'disconnected' }
        return
      case 'notify_klippy_ready':
      case 'notify_klippy_shutdown':
        this.#syncKlippy().catch(() => {})
        return
    }
  }
}

export function describeLink(link: Link): string {
  switch (link.type) {
    case 'connecting':
      return 'connecting'
    case 'offline':
      return `offline: ${link.error}`
    case 'online':
      return link.klippy === 'ready'
        ? 'ready'
        : `Klipper ${link.klippy}${link.message ? `: ${link.message}` : ''}`
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Checks access to Moonraker even when Klipper is still starting or offline. */
export async function probeMoonraker(url: string, signal: AbortSignal): Promise<KlippyState> {
  try {
    const response = await fetch(new URL('/server/info', url), {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      throw new MoonrakerError('Moonraker requires authentication. Topsail needs a trusted connection from the machine running it.')
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new MoonrakerError(`Moonraker returned HTTP ${response.status}. Check the printer address or supply the full Moonraker URL.`)
    }
    const info = await response.json() as { result?: { klippy_state?: KlippyState; moonraker_version?: string } } | null
    const state = info?.result?.klippy_state
    if (typeof info?.result?.moonraker_version !== 'string' ||
        !state || !['ready', 'startup', 'shutdown', 'error', 'disconnected'].includes(state)) {
      throw new MoonrakerError('The address did not return Moonraker server information.')
    }
    return state
  } catch (error) {
    if (error instanceof MoonrakerError) throw error
    throw new MoonrakerError('Could not connect to Moonraker. Check the printer address or supply the full Moonraker URL.')
  }
}
