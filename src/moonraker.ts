/**
 * One printer's Moonraker connection: the single owner of its live state.
 *
 * It keeps a websocket open, subscribes to Klipper's printer objects and
 * merges every status update, so tools read current state without polling.
 * Every change to that state goes through `#update`, which dispatches a
 * `change` event, so subscribers hear of it as it happens.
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
  heaters: ['available_heaters', 'available_sensors'],
  exclude_object: null,
}

/** Klipper object names, which vary by printer. A temperature_fan is also a sensor. */
export const FAN = /^(fan$|(heater_fan|controller_fan|fan_generic|temperature_fan) )/
export const FILAMENT_SENSOR = /^filament_(switch|motion)_sensor /

export type PrinterObjects = Record<string, Record<string, unknown>>

const CALL_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 10 * 60_000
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

export class Moonraker extends EventTarget {
  #link: Link = { type: 'connecting' }
  #objects: PrinterObjects = {}

  readonly url: string
  readonly #clientVersion: string
  #socket: WebSocket | undefined
  #pending = new Map<number, Pending>()
  #nextId = 1
  #retries = 0
  #retryTimer: NodeJS.Timeout | undefined
  #closed = false
  /** Syncs asked for so far; a pass publishes only if none came after it began. */
  #syncsRequested = 0
  /** The one sync loop under way, if any. */
  #syncing: Promise<void> | undefined

  constructor(options: { url: string; clientVersion: string }) {
    super()
    this.url = options.url
    this.#clientVersion = options.clientVersion
  }

  get link(): Link {
    return this.#link
  }

  /** Current Klipper object state; empty unless Klipper is ready. */
  get objects(): Readonly<PrinterObjects> {
    return this.#objects
  }

  /** The one way the live state changes. */
  #update(change: { link?: Link; objects?: PrinterObjects }): void {
    this.#link = change.link ?? this.#link
    this.#objects = change.objects ?? this.#objects
    this.dispatchEvent(new Event('change'))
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

  /** Stores a G-code file without printing it, replacing one with the same name. */
  async upload(filename: string, file: Blob): Promise<void> {
    const form = new FormData()
    form.set('root', 'gcodes')
    form.set('print', 'false')
    form.set('file', file, filename)
    const response = await fetch(new URL('/server/files/upload', this.url), {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    })
    await response.body?.cancel()
    if (!response.ok) {
      throw new MoonrakerError(`Moonraker refused the upload (HTTP ${response.status}).`)
    }
  }

  /** Reads a small file beside the G-code, such as a thumbnail, or undefined if there's none. */
  async download(path: string): Promise<{ bytes: Uint8Array; type: string } | undefined> {
    const response = await fetch(
      new URL(`/server/files/gcodes/${path.split('/').map(encodeURIComponent).join('/')}`, this.url),
      { redirect: 'error', signal: AbortSignal.timeout(10_000) },
    )
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !type.startsWith('image/')) {
      await response.body?.cancel()
      return undefined
    }
    return { bytes: new Uint8Array(await response.arrayBuffer()), type }
  }

  #connect(): void {
    const url = new URL('/websocket', this.url)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    this.#socket = socket
    this.#update({ link: { type: 'connecting' } })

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
      // Supersedes any sync under way: it read the closed socket's Klipper.
      this.#syncsRequested++
      this.#update({
        objects: {},
        ...(this.#link.type !== 'offline' && {
          link: { type: 'offline', error: "Can't reach Moonraker." },
        }),
      })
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
    } catch (error) {
      this.#update({ link: { type: 'offline', error: errorMessage(error) } })
      socket.close()
      return
    }
    this.#requestSync()
  }

  /**
   * Asks for Klippy's state to be read again. One loop reads it, the only
   * writer of Klipper state: requests made while it reads coalesce into one
   * more pass, and a pass a newer request superseded publishes nothing.
   * The loop owns failure too: a current pass that fails takes the printer
   * offline and closes the socket, so it reconnects and reads afresh.
   */
  #requestSync(): void {
    this.#syncsRequested++
    this.#syncing ??= this.#runSyncs()
  }

  async #runSyncs(): Promise<void> {
    try {
      for (;;) {
        const request = this.#syncsRequested
        let state: { link: Link; objects: PrinterObjects }
        try {
          state = await this.#readKlippy()
        } catch (error) {
          if (request === this.#syncsRequested) {
            // Never left ready with stale objects; closing reconnects.
            this.#update({ objects: {}, link: { type: 'offline', error: errorMessage(error) } })
            this.#socket?.close()
            return
          }
          continue
        }
        if (request === this.#syncsRequested) {
          this.#update(state)
          return
        }
      }
    } finally {
      // In the same turn as the last check, so no request falls between.
      this.#syncing = undefined
    }
  }

  /** Reads Klippy's state and, once it's ready, subscribes to its objects. */
  async #readKlippy(): Promise<{ link: Link; objects: PrinterObjects }> {
    const info = await this.call<{ klippy_state: KlippyState }>('server.info')
    if (info.klippy_state !== 'ready') {
      return {
        objects: {},
        link: { type: 'online', klippy: info.klippy_state, message: await this.#klippyMessage() },
      }
    }
    // Sensors and fans vary by printer (a chamber sensor, extruder1), so ask which exist first.
    const [sensors, loaded] = await Promise.all([
      this.call<{ status: { heaters?: { available_sensors?: string[] } } }>(
        'printer.objects.query',
        { objects: { heaters: ['available_sensors'] } },
      ),
      this.call<{ objects: string[] }>('printer.objects.list'),
    ])
    const found = [
      // Klipper counts heaters among its sensors.
      ...(sensors.status.heaters?.available_sensors ?? []),
      ...loaded.objects.filter((name) => FAN.test(name) || FILAMENT_SENSOR.test(name)),
    ]
    const { status } = await this.call<{ status: PrinterObjects }>(
      'printer.objects.subscribe',
      {
        objects: {
          ...SUBSCRIBED_OBJECTS,
          // Every field: Klipper answers null for one asked for by name that
          // an object lacks, such as a plain sensor's target.
          ...Object.fromEntries(found.map((name) => [name, null])),
        },
      },
    )
    return { objects: status, link: { type: 'online', klippy: 'ready' } }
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
        const objects = { ...this.#objects }
        for (const [name, fields] of Object.entries(changes)) {
          objects[name] = { ...objects[name], ...fields }
        }
        this.#update({ objects })
        return
      }
      // Klippy's state is read again by the one sync loop, never set here.
      case 'notify_klippy_disconnected':
      case 'notify_klippy_ready':
      case 'notify_klippy_shutdown':
        this.#requestSync()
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
