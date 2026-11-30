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

async function startTopsail(permissions = '', token?: string) {
  moonraker = await FakeMoonraker.start()
  fleet = new Fleet(
    parseConfig(`[printers.voron]\nurl = "${moonraker.url}"\n[printers.voron.permissions]\n${permissions}`, {}),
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

async function connect(era: Era, answer?: 'approve' | 'decline') {
  const client = new Client(
    { name: 'test', version: '1' },
    {
      capabilities: answer ? { elicitation: { form: {} } } : {},
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
    },
  )
  if (answer) {
    client.setRequestHandler('elicitation/create', async () =>
      answer === 'approve'
        ? { action: 'accept', content: { approve: true } }
        : { action: 'decline' },
    )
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
  const args = { script: 'PARK\nRESTART' }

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
