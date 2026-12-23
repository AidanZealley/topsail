import { createServer } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'

type Call = { method: string; params?: Record<string, unknown> }

/** A Moonraker that answers over its websocket and records every call. */
export class FakeMoonraker {
  readonly calls: Call[] = []
  objects: Record<string, Record<string, unknown>> = {
    print_stats: { state: 'standby', filename: '', print_duration: 0 },
    virtual_sdcard: { progress: 0 },
    extruder: { temperature: 24.5, target: 0 },
    heater_bed: { temperature: 23.1, target: 0 },
    toolhead: { position: [0, 0, 0, 0], homed_axes: '' },
    heaters: {
      available_heaters: ['extruder', 'heater_bed', 'heater_generic chamber'],
      available_sensors: [
        'extruder', 'heater_bed', 'heater_generic chamber', 'temperature_sensor enclosure', 'temperature_fan exhaust',
      ],
    },
    'heater_generic chamber': { temperature: 22, target: 0 },
    'temperature_sensor enclosure': { temperature: 31.26, measured_min_temp: 20, measured_max_temp: 40 },
    'temperature_fan exhaust': { temperature: 30, target: 45, speed: 0.5, rpm: null },
    'heater_fan hotend': { speed: 1, rpm: 4999.6 },
    'filament_switch_sensor runout': { enabled: true, filament_detected: false },
  }
  settings: Record<string, Record<string, unknown>> = {
    'gcode_macro print_start': {
      description: 'Heat, home and mesh',
      gcode: 'M190 S{params.BED}\nM109 S{params.EXTRUDER|default(200)}\n{% set x = params["CHAMBER"] %}',
    },
    'gcode_macro _helper': { gcode: 'G28' },
    'gcode_macro park': { gcode: 'G1 X0' },
  }
  files: { path: string; modified: number; size: number }[] = []
  metadata: Record<string, unknown> = {}
  jobs: { filename: string; status: string; start_time: number; print_duration: number; filament_used: number }[] = []
  console: { message: string; time: number; type: string }[] = []
  temperatures: Record<string, Record<string, number[]>> = {}
  /** Pictures to serve, by URL path. */
  pictures: Record<string, Buffer> = {}
  /** Methods it never answers, so their calls time out. */
  readonly silent = new Set<string>()
  readonly uploads: { filename: string; bytes: Buffer; print: string | null }[] = []
  #http = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/server/info') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        result: { klippy_state: 'ready', moonraker_version: 'test' },
      }))
      return
    }
    const picture = this.pictures[req.url ?? '']
    if (picture) {
      res.writeHead(200, { 'content-type': 'image/png' }).end(picture)
      return
    }
    if (req.method !== 'POST' || req.url !== '/server/files/upload') {
      res.writeHead(404).end()
      return
    }
    const form = await new Response(Readable.toWeb(req) as ReadableStream, {
      headers: { 'content-type': req.headers['content-type'] ?? '' },
    }).formData()
    const file = form.get('file')
    if (!(file instanceof File) || form.get('root') !== 'gcodes') {
      res.writeHead(400).end()
      return
    }
    const bytes = Buffer.from(await file.arrayBuffer())
    this.uploads.push({ filename: file.name, bytes, print: form.get('print') as string | null })
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({
      item: { path: file.name, root: 'gcodes', size: bytes.length },
      print_started: form.get('print') === 'true',
      print_queued: false,
    }))
  })
  #server = new WebSocketServer({ server: this.#http })
  #sockets = new Set<WebSocket>()

  constructor() {
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket)
      socket.on('message', (data) => {
        const { id, method, params } = JSON.parse(String(data))
        this.calls.push({ method, params })
        if (this.silent.has(method)) return
        const reply = (result: unknown) =>
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
        switch (method) {
          case 'server.info':
            return reply({ klippy_state: 'ready' })
          case 'printer.objects.query':
            return reply({
              eventtime: 1,
              status: Object.fromEntries(
                Object.keys(params.objects).map((name) => [
                  name,
                  name === 'configfile' ? { settings: this.settings } : this.objects[name],
                ]),
              ),
            })
          case 'printer.objects.subscribe':
            return reply({ eventtime: 1, status: this.#asked(params.objects) })
          case 'printer.objects.list':
            return reply({ objects: Object.keys(this.objects) })
          case 'server.history.list':
            return reply({
              jobs: this.jobs
                .filter((job) => job.start_time > (params.since ?? -1))
                .slice(0, (params.limit ?? 50) || undefined),
            })
          case 'server.gcode_store':
            return reply({ gcode_store: this.console })
          case 'server.temperature_store':
            return reply(this.temperatures)
          case 'server.files.metadata':
            return reply(this.metadata[params.filename] ?? {})
          case 'server.files.list':
            return reply(this.files)
          default:
            return reply('ok')
        }
      })
    })
  }

  /** Only what was asked for, as Klipper answers: null for a named field an object lacks. */
  #asked(wanted: Record<string, string[] | null>) {
    return Object.fromEntries(
      Object.entries(wanted).map(([name, fields]) => {
        const object = this.objects[name] ?? {}
        return [name, fields ? Object.fromEntries(fields.map((field) => [field, object[field] ?? null])) : object]
      }),
    )
  }

  get url(): string {
    const address = this.#server.address()
    if (typeof address === 'string' || !address) throw new Error('Not listening')
    return `http://127.0.0.1:${address.port}`
  }

  static async start(): Promise<FakeMoonraker> {
    const fake = new FakeMoonraker()
    fake.#http.listen(0, '127.0.0.1')
    await once(fake.#http, 'listening')
    return fake
  }

  /** Pushes a status change, as Klipper does while printing. */
  update(changes: Record<string, Record<string, unknown>>): void {
    const message = JSON.stringify({ jsonrpc: '2.0', method: 'notify_status_update', params: [changes, 2] })
    for (const socket of this.#sockets) socket.send(message)
  }

  /** Tells of a change in Klippy's state, as Moonraker does. */
  klippy(event: 'ready' | 'disconnected' | 'shutdown'): void {
    const message = JSON.stringify({ jsonrpc: '2.0', method: `notify_klippy_${event}` })
    for (const socket of this.#sockets) socket.send(message)
  }

  called(method: string): boolean {
    return this.calls.some((call) => call.method === method)
  }

  close(): Promise<void> {
    for (const socket of this.#sockets) socket.terminate()
    this.#server.close()
    return new Promise((resolve) => this.#http.close(() => resolve()))
  }
}
