import { createHash } from 'node:crypto'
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
    toolhead: { position: [0, 0, 0, 0], homed_axes: '', axis_minimum: [0, 0, 0, 0], axis_maximum: [250, 250, 250, 0] },
    heaters: { available_heaters: ['extruder', 'heater_bed', 'heater_generic chamber'] },
    'heater_generic chamber': { temperature: 22, target: 0 },
  }
  settings: Record<string, Record<string, unknown>> = {
    'gcode_macro print_start': {
      description: 'Heat, home and mesh',
      gcode: 'M190 S{params.BED}\nM109 S{params.EXTRUDER|default(200)}\n{% set x = params["CHAMBER"] %}',
    },
    'gcode_macro _helper': { gcode: 'G28' },
    'gcode_macro park': { gcode: 'G1 X0' },
    printer: { kinematics: 'corexy' },
    extruder: { max_temp: 300 },
    heater_bed: { max_temp: 120 },
  }
  apiKey: string | undefined
  readonly uploads: { filename: string; bytes: Buffer; print: string | null }[] = []
  uploadOutcome: 'started' | 'queued' | 'stored' = 'started'
  #http = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/server/files/upload') {
      res.writeHead(404).end()
      return
    }
    if (this.apiKey && req.headers['x-api-key'] !== this.apiKey) {
      res.writeHead(401).end()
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
    if (form.get('checksum') !== createHash('sha256').update(bytes).digest('hex')) {
      res.writeHead(422).end()
      return
    }
    this.uploads.push({ filename: file.name, bytes, print: form.get('print') as string | null })
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({
      item: { path: file.name, root: 'gcodes', size: bytes.length },
      print_started: this.uploadOutcome === 'started',
      print_queued: this.uploadOutcome === 'queued',
    }))
  })
  #server = new WebSocketServer({ server: this.#http })
  #sockets = new Set<WebSocket>()

  constructor() {
    this.#server.on('connection', (socket) => {
      this.#sockets.add(socket)
      let identified = this.apiKey === undefined
      socket.on('message', (data) => {
        const { id, method, params } = JSON.parse(String(data))
        this.calls.push({ method, params })
        const reply = (result: unknown) =>
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
        if (method === 'server.connection.identify') {
          identified ||= params.api_key === this.apiKey
          return identified
            ? reply({ connection_id: 1 })
            : socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 401, message: 'Unauthorized' } }))
        }
        if (!identified) return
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
            return reply({ eventtime: 1, status: this.objects })
          case 'server.files.list':
            return reply([
              { path: 'old.gcode', modified: 1, size: 10 },
              { path: 'benchy.gcode', modified: 2, size: 20 },
            ])
          default:
            return reply('ok')
        }
      })
    })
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

  called(method: string): boolean {
    return this.calls.some((call) => call.method === method)
  }

  close(): Promise<void> {
    for (const socket of this.#sockets) socket.terminate()
    this.#server.close()
    return new Promise((resolve) => this.#http.close(() => resolve()))
  }
}
