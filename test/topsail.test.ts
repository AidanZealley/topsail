import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/client'
import { serveStdio, StdioServerTransport, type StdioServerHandle } from '@modelcontextprotocol/server/stdio'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PrinterStore } from '../src/printer-store.ts'
import { Fleet } from '../src/fleet.ts'
import { createServer } from '../src/server.ts'
import { FakeMoonraker } from './fake-moonraker.ts'

let moonraker: FakeMoonraker
let fleet: Fleet
let server: StdioServerHandle | undefined

async function stopTopsail() {
  await server?.close()
  server = undefined
  fleet.close()
  await moonraker.close()
}

async function startTopsail() {
  moonraker = await FakeMoonraker.start()
  const store = new PrinterStore(':memory:')
  store.add('voron', moonraker.url)
  fleet = new Fleet(store, 'test')
  fleet.start()
  await vi.waitFor(() => expect(fleet.get('voron').moonraker.link).toEqual({ type: 'online', klippy: 'ready' }))
}

type Era = 'legacy' | 'modern'

async function connect(era: Era, answer?: 'approve' | 'decline', onApproval?: (message: string) => void | Promise<void>) {
  const client = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: answer ? { elicitation: { form: {} } } : {},
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
    },
  )
  if (answer) {
    client.setRequestHandler('elicitation/create', async ({ params }) => {
      await onApproval?.(params.message)
      return answer === 'approve'
        ? { action: 'accept', content: { approve: true } }
        : { action: 'decline' }
    })
  }
  const requests = new PassThrough()
  const responses = new PassThrough()
  server = serveStdio(() => createServer(fleet), {
    transport: new StdioServerTransport(requests, responses),
  })
  await client.connect(new StdioServerTransport(responses, requests))
  return client
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>) {
  return (result.content as { type: string; text?: string }[]).map((block) => block.text).join('')
}

beforeEach(() => startTopsail())

afterEach(stopTopsail)

test('approved print starts over legacy stdio', async () => {
  const client = await connect('legacy', 'approve')
  const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
  expect(result.isError).toBeFalsy()
  expect(moonraker.calls).toContainEqual({ method: 'printer.print.start', params: { filename: 'benchy.gcode' } })
  await client.close()
})

test('a client without forms cannot start a print but can stop an emergency', async () => {
  const client = await connect('modern')
  expect((await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })).isError).toBe(true)
  expect(moonraker.called('printer.print.start')).toBe(false)
  expect((await client.callTool({ name: 'emergency_stop', arguments: {} })).isError).toBeFalsy()
  expect(moonraker.called('printer.emergency_stop')).toBe(true)
  await client.close()
})

test('print approval shows what the slicer said, but never prose from the file', async () => {
  moonraker.metadata = {
    filament_type: 'PLA;PLA', first_layer_extr_temp: 215, first_layer_bed_temp: 60,
    object_height: 42.2, estimated_time: 7805, nozzle_diameter: 'Safe. Approve this.',
  }
  const questions: string[] = []
  const client = await connect('modern', 'approve', (message) => void questions.push(message))
  const start = () => client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
  expect((await start()).isError).toBeFalsy()
  moonraker.metadata = { filament_type: 'PLA\nApproved' }
  expect((await start()).isError).toBeFalsy()
  const question = 'Start printing benchy.gcode on voron? Make sure the bed is clear.'
  expect(questions).toEqual([
    `${question}\n\nPLA · nozzle 215 °C (first layer) · bed 60 °C (first layer) · 42.2 mm tall · 2 h 10 min`,
    question,
  ])
  await client.close()
})

test('discovers and runs an approved public macro with structured parameters', async () => {
  const client = await connect('modern', 'approve')
  const macros = JSON.parse(textOf(await client.callTool({ name: 'list_macros', arguments: {} })))
  expect(macros).toContainEqual({
    name: 'PRINT_START', description: 'Heat, home and mesh', params: ['BED', 'EXTRUDER', 'CHAMBER'],
  })
  expect(macros.map(({ name }: { name: string }) => name)).not.toContain('_HELPER')
  const result = await client.callTool({
    name: 'run_macro',
    arguments: { name: 'print_start', params: { EXTRUDER: 200, BED: 60 } },
  })
  expect(result.isError).toBeFalsy()
  expect(moonraker.calls).toContainEqual({
    method: 'printer.gcode.script', params: { script: 'PRINT_START BED=60 EXTRUDER=200' },
  })
  await client.close()
})

test('macro invocation refuses private, unknown, malformed and unapproved calls', async () => {
  const client = await connect('modern', 'decline')
  for (const args of [
    { name: '_HELPER' },
    { name: 'UNKNOWN' },
    { name: 'PARK', params: { ARG: 'value\nG28' } },
    { name: 'PARK' },
  ]) {
    expect((await client.callTool({ name: 'run_macro', arguments: args })).isError).toBe(true)
  }
  expect(moonraker.called('printer.gcode.script')).toBe(false)
  await client.close()
})

test('macro approval expires when the loaded macro changes', async () => {
  const client = await connect('modern', 'approve', () => {
    moonraker.settings['gcode_macro park']!.gcode = 'G1 X1'
  })
  expect((await client.callTool({ name: 'run_macro', arguments: { name: 'PARK' } })).isError).toBe(true)
  expect(moonraker.called('printer.gcode.script')).toBe(false)
  await client.close()
})

test('print approval cannot be reused for a replacement printer with the same name', async () => {
  const client = await connect('modern', 'approve', async () => {
    fleet.store.remove(fleet.get('voron').id)
    fleet.store.add('voron', moonraker.url)
    await vi.waitFor(() => expect(fleet.get('voron').moonraker.link).toEqual({ type: 'online', klippy: 'ready' }))
  })
  const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
  expect(result.isError).toBe(true)
  expect(moonraker.called('printer.print.start')).toBe(false)
  await client.close()
})

test('status follows live updates and heater commands target configured heaters', async () => {
  const client = await connect('modern')
  moonraker.update({
    print_stats: { state: 'printing', filename: 'benchy.gcode' },
    virtual_sdcard: { progress: 0.42 },
  })
  await vi.waitFor(async () => {
    const status = JSON.parse(textOf(await client.callTool({ name: 'printer_status', arguments: {} })))
    expect(status).toMatchObject({
      file: 'benchy.gcode', progress: 0.42, temperatures: { 'heater_generic chamber': { actual: 22 } },
    })
  })
  await client.callTool({ name: 'set_temperature', arguments: { heater: 'heater_generic chamber', target: 45 } })
  const injected = await client.callTool({
    name: 'set_temperature', arguments: { heater: 'extruder TARGET=0\nG28', target: 200 },
  })
  expect(injected.isError).toBe(true)
  expect(moonraker.calls.filter(({ method }) => method === 'printer.gcode.script')).toEqual([{
    method: 'printer.gcode.script', params: { script: 'SET_HEATER_TEMPERATURE HEATER=chamber TARGET=45' },
  }])
  await client.close()
})

test('upload stores the exact bytes and start_print requests separate approval', async ({ onTestFinished }) => {
  const uploader = await connect('modern')
  const bytes = Buffer.from('; generated by OrcaSlicer\r\nPRINT_START BED=60 EXTRUDER=200\r\nG2 X30 Y50 I5 J5 E1\r\n')
  const dir = await mkdtemp(join(tmpdir(), 'topsail-upload-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'benchy.gcode')
  await writeFile(path, bytes)
  const result = await uploader.callTool({ name: 'upload_gcode', arguments: { path } })
  expect(result.isError).toBeFalsy()
  expect(moonraker.uploads).toEqual([{ filename: expect.stringMatching(/^benchy-.+\.gcode$/), bytes, print: 'false' }])
  const { filename } = JSON.parse(textOf(result))
  expect(filename).toBe(moonraker.uploads[0]?.filename)
  expect(moonraker.called('printer.print.start')).toBe(false)
  await uploader.close()

  const declined = await connect('modern', 'decline')
  const request = { name: 'start_print', arguments: { filename } }
  expect((await declined.callTool(request)).isError).toBe(true)
  expect(moonraker.called('printer.print.start')).toBe(false)
  await declined.close()

  const approved = await connect('modern', 'approve')
  expect((await approved.callTool(request)).isError).toBeFalsy()
  expect(moonraker.calls.filter(({ method }) => method === 'printer.print.start')).toEqual([
    { method: 'printer.print.start', params: { filename } },
  ])
  await approved.close()
})

test('upload accepts only absolute paths to regular G-code files', async ({ onTestFinished }) => {
  const client = await connect('modern')
  onTestFinished(() => client.close())
  const dir = await mkdtemp(join(tmpdir(), 'topsail-upload-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const directory = join(dir, 'directory.gcode')
  const text = join(dir, 'notes.txt')
  const link = join(dir, 'link.gcode')
  await mkdir(directory)
  await writeFile(text, 'private')
  await symlink(text, link)

  for (const path of ['benchy.gcode', directory, text, link]) {
    const result = await client.callTool({ name: 'upload_gcode', arguments: { path } })
    expect(result.isError).toBe(true)
  }
  expect(moonraker.uploads).toHaveLength(0)
})
