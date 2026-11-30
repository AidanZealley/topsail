import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { Fleet } from '../src/fleet.ts'
import { serveHttp } from '../src/http.ts'
import { FakeMoonraker } from './fake-moonraker.ts'

let moonraker: FakeMoonraker
let fleet: Fleet
let http: Server

async function stopTopsail() {
  http.close()
  fleet.close()
  await moonraker.close()
}

async function startTopsail(permissions = '', token?: string, printerConfig = '') {
  moonraker = await FakeMoonraker.start()
  fleet = new Fleet(
    parseConfig(`[printers.voron]\nurl = "${moonraker.url}"\n[printers.voron.permissions]\n${permissions}\n${printerConfig}`, {}),
    'test',
  )
  fleet.start()
  await vi.waitFor(() => expect(fleet.get('voron').moonraker.link).toEqual({ type: 'online', klippy: 'ready' }))
  http = await serveHttp(fleet, { host: '127.0.0.1', port: 0, token })
}

function endpoint() {
  return new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`)
}

type Era = 'legacy' | 'modern'

async function connect(era: Era, answer?: 'approve' | 'decline', onApproval?: () => void) {
  const client = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: answer ? { elicitation: { form: {} } } : {},
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
    },
  )
  if (answer) {
    client.setRequestHandler('elicitation/create', async () => {
      onApproval?.()
      return answer === 'approve'
        ? { action: 'accept', content: { approve: true } }
        : { action: 'decline' }
    })
  }
  await client.connect(new StreamableHTTPClientTransport(endpoint()))
  return client
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>) {
  return (result.content as { type: string; text?: string }[]).map((block) => block.text).join('')
}

beforeEach(() => startTopsail())

afterEach(stopTopsail)

describe.each<Era>(['legacy', 'modern'])('%s era', (era) => {
  test('status reflects live updates without polling', async () => {
    const client = await connect(era)
    moonraker.update({ print_stats: { state: 'printing', filename: 'benchy.gcode' }, virtual_sdcard: { progress: 0.42 } })
    await vi.waitFor(() => expect(fleet.get('voron').moonraker.objects.virtual_sdcard?.progress).toBe(0.42))

    const status = JSON.parse(textOf(await client.callTool({ name: 'printer_status', arguments: {} })))
    expect(status).toMatchObject({ printer: 'voron', state: 'printing', file: 'benchy.gcode', progress: 0.42 })
    await client.close()
  })

  test('starting a print runs once the person approves', async () => {
    const client = await connect(era, 'approve')
    const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
    expect(result.isError).toBeFalsy()
    expect(moonraker.calls).toContainEqual({ method: 'printer.print.start', params: { filename: 'benchy.gcode' } })
    await client.close()
  })

  test('starting a print is refused when the person declines', async () => {
    const client = await connect(era, 'decline')
    const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
    expect(result.isError).toBe(true)
    expect(moonraker.called('printer.print.start')).toBe(false)
    await client.close()
  })

  test("asking is refused when the client can't ask the person", async () => {
    const client = await connect(era)
    const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toMatch(/can't ask them/)
    expect(moonraker.called('printer.print.start')).toBe(false)
    await client.close()
  })

  test('G-code is off by default, but emergency stop always works', async () => {
    const client = await connect(era, 'approve')
    const gcode = await client.callTool({ name: 'run_gcode', arguments: { script: 'G28' } })
    expect(gcode.isError).toBe(true)
    expect(moonraker.called('printer.gcode.script')).toBe(false)

    const stop = await client.callTool({ name: 'emergency_stop', arguments: {} })
    expect(stop.isError).toBeFalsy()
    expect(moonraker.called('printer.emergency_stop')).toBe(true)
    await client.close()
  })
})

test.each([
  { restart: 'ask', startPrint: 'allow', answer: undefined, runs: false },
  { restart: 'allow', startPrint: 'ask', answer: undefined, runs: false },
  { restart: 'ask', startPrint: 'ask', answer: 'decline', runs: false },
  { restart: 'ask', startPrint: 'ask', answer: 'approve', runs: true },
  { restart: 'deny', startPrint: 'ask', answer: 'approve', runs: false },
  { restart: 'allow', startPrint: 'allow', answer: undefined, runs: true },
] as const)('raw G-code with restart=$restart, start_print=$startPrint and answer=$answer', async ({
  restart, startPrint, answer, runs,
}) => {
  await stopTopsail()
  await startTopsail(`gcode = "allow"\nrestart = "${restart}"\nstart_print = "${startPrint}"`)
  const client = await connect('modern', answer)
  const args = { script: 'G28\nG90' }

  const result = await client.callTool({ name: 'run_gcode', arguments: args })
  expect(Boolean(result.isError)).toBe(!runs)
  expect(moonraker.calls.filter((call) => call.method === 'printer.gcode.script')).toEqual(
    runs ? [{ method: 'printer.gcode.script', params: args }] : [],
  )
  await client.close()
})

test('status reports every heater, and set_temperature only addresses real ones', async () => {
  const client = await connect('modern')
  const status = JSON.parse(textOf(await client.callTool({ name: 'printer_status', arguments: {} })))
  expect(Object.keys(status.temperatures)).toEqual(['extruder', 'heater_bed', 'heater_generic chamber'])

  await client.callTool({ name: 'set_temperature', arguments: { heater: 'heater_generic chamber', target: 45 } })
  expect(moonraker.calls).toContainEqual({
    method: 'printer.gcode.script',
    params: { script: 'SET_HEATER_TEMPERATURE HEATER=chamber TARGET=45' },
  })

  const injected = await client.callTool({ name: 'set_temperature', arguments: { heater: 'extruder TARGET=0\nG28', target: 200 } })
  expect(injected.isError).toBe(true)
  expect(moonraker.calls.filter((call) => call.method === 'printer.gcode.script')).toHaveLength(1)
  await client.close()
})

test('cooling is never gated, even when heating is denied', async () => {
  await stopTopsail()
  await startTopsail('heat = "deny"')
  const client = await connect('modern')
  const heat = await client.callTool({ name: 'set_temperature', arguments: { heater: 'extruder', target: 200 } })
  expect(heat.isError).toBe(true)
  const cool = await client.callTool({ name: 'set_temperature', arguments: { heater: 'extruder', target: 0 } })
  expect(cool.isError).toBeFalsy()
  expect(moonraker.calls).toContainEqual({
    method: 'printer.gcode.script',
    params: { script: 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=0' },
  })
  await client.close()
})

test('list_macros shows public macros with the parameters they read', async () => {
  const client = await connect('modern')
  const macros = JSON.parse(textOf(await client.callTool({ name: 'list_macros', arguments: {} })))
  expect(macros).toEqual([
    { name: 'PARK', params: [] },
    { name: 'PRINT_START', description: 'Heat, home and mesh', params: ['BED', 'EXTRUDER', 'CHAMBER'] },
  ])
  const all = JSON.parse(textOf(await client.callTool({ name: 'list_macros', arguments: { include_internal: true } })))
  expect(all.map((macro: { name: string }) => macro.name)).toContain('_HELPER')
  await client.close()
})

test('HTTP needs the bearer token when one is set', async () => {
  http.close()
  http = await serveHttp(fleet, { host: '127.0.0.1', port: 0, token: 'secret' })
  const response = await fetch(endpoint(), { method: 'POST', body: '{}' })
  expect(response.status).toBe(401)
})

test('HTTP refuses to listen beyond loopback without a token', () => {
  expect(() => serveHttp(fleet, { host: '0.0.0.0', port: 0 })).toThrow(/TOPSAIL_TOKEN/)
})

const uploadLimits = `
[printers.voron.upload]
min = [0, 0, 0]
max = [250, 250, 250]
temperatures = { extruder = 260, bed = 110 }
`
const sliced = '; generated by OrcaSlicer\r\nSET_GCODE_OFFSET X=0 Y=0 Z=0 MOVE=0\r\nG28\r\nG90\r\nG1 X30 Y50 Z0.2 F1200\r\n'

test.each(['legacy', 'modern'] as const)('upload screens, asks for approval and sends exact bytes in the %s era', async (era) => {
  await stopTopsail()
  await startTopsail('', undefined, uploadLimits)
  const client = await connect(era, 'approve')
  const bytes = Buffer.from(sliced)
  const result = await client.callTool({
    name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: bytes.toString('base64') },
  })
  expect(result.isError).toBeFalsy()
  expect(moonraker.uploads).toEqual([{ filename: expect.stringMatching(/^benchy-.+\.gcode$/), bytes, print: 'true' }])
  expect(JSON.parse(textOf(result))).toEqual({ filename: moonraker.uploads[0]?.filename, outcome: 'started' })
  await client.close()
})

test('upload refuses a declined print before any POST', async () => {
  await stopTopsail()
  await startTopsail('', undefined, uploadLimits)
  const client = await connect('legacy', 'decline')
  const result = await client.callTool({
    name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced).toString('base64') },
  })
  expect(result.isError).toBe(true)
  expect(moonraker.uploads).toHaveLength(0)
  await client.close()
})

test('upload reports the filename when Moonraker stores the file without starting', async () => {
  await stopTopsail()
  await startTopsail('start_print = "allow"', undefined, uploadLimits)
  moonraker.uploadOutcome = 'stored'
  const client = await connect('modern')
  const result = await client.callTool({
    name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced).toString('base64') },
  })
  expect(result.isError).toBe(true)
  expect(moonraker.uploads).toHaveLength(1)
  expect(textOf(result)).toContain(moonraker.uploads[0]!.filename)
  await client.close()
})

test('manual and file G-code share command and temperature checks', async () => {
  await stopTopsail()
  await startTopsail('gcode = "allow"\nrestart = "allow"\nstart_print = "allow"', undefined, uploadLimits)
  const client = await connect('modern')
  for (const [command, reason] of [
    ['RESTART', /gated action/],
    ['M109 S261', /260 °C/],
    ['PARK', /allowlist/],
  ] as const) {
    const manual = await client.callTool({ name: 'run_gcode', arguments: { script: command } })
    const file = await client.callTool({
      name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced + command + '\n').toString('base64') },
    })
    for (const result of [manual, file]) {
      expect(result.isError).toBe(true)
      expect(textOf(result)).toMatch(reason)
    }
  }
  expect(moonraker.called('printer.gcode.script')).toBe(false)
  expect(moonraker.uploads).toHaveLength(0)
  await client.close()
})

test.each([
  ['G91\nG1 X221', /travel bounds/],
  ['; comment\rRESTART', /line endings/],
  ['G92 X0', /invalid or repeated X/i],
  ['M104 S210', /turned off/],
] as const)('blocks upload containing %j before posting', async (command, reason) => {
  await stopTopsail()
  await startTopsail('start_print = "allow"\nheat = "deny"', undefined, uploadLimits)
  const client = await connect('modern')
  const result = await client.callTool({
    name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced + command + '\n').toString('base64') },
  })
  expect(result.isError).toBe(true)
  expect(textOf(result)).toMatch(reason)
  expect(moonraker.uploads).toHaveLength(0)
  await client.close()
})

test('upload rechecks live travel limits after approval', async () => {
  await stopTopsail()
  await startTopsail('', undefined, '[printers.voron.upload]')
  const client = await connect('modern', 'approve', () => {
    moonraker.objects.toolhead!.axis_maximum = [25, 250, 250, 0]
  })
  const result = await client.callTool({
    name: 'upload_gcode', arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced).toString('base64') },
  })
  expect(result.isError).toBe(true)
  expect(textOf(result)).toMatch(/X30 is outside/)
  expect(moonraker.uploads).toHaveLength(0)
  await client.close()
})

test('both screens use updated heater limits and local caps cannot raise them', async () => {
  await stopTopsail()
  await startTopsail('gcode = "allow"\nrestart = "allow"\nstart_print = "allow"', undefined, uploadLimits)
  const client = await connect('modern')
  const script = 'M104 S245'
  const manual = { name: 'run_gcode', arguments: { script } }
  const file = {
    name: 'upload_gcode',
    arguments: { name: 'benchy.gcode', bytes: Buffer.from(sliced + script + '\n').toString('base64') },
  }
  expect((await client.callTool(manual)).isError).toBeFalsy()
  expect((await client.callTool(file)).isError).toBeFalsy()

  moonraker.settings.extruder!.max_temp = 240
  for (const call of [manual, file]) {
    const result = await client.callTool(call)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toMatch(/240 °C/)
  }
  expect(moonraker.uploads).toHaveLength(1)
  expect(moonraker.calls.filter(({ method }) => method === 'printer.gcode.script')).toHaveLength(1)
  await client.close()
})
