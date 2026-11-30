import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, test } from 'vitest'
import { PrinterStore } from '../src/printer-store.ts'
import { FakeMoonraker } from './fake-moonraker.ts'

test('local sessions share saved printers and require exact removal confirmation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'topsail-test-'))
  const moonraker = await FakeMoonraker.start()
  const first = new Client({ name: 'first', version: '1' }, { versionNegotiation: { mode: 'auto' } })
  const second = new Client(
    { name: 'second', version: '1' },
    { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } },
  )
  let typedId = 'wrong'
  let holdNextPrompt = false
  const promptShown = Promise.withResolvers<void>()
  const releasePrompt = Promise.withResolvers<void>()
  second.setRequestHandler('elicitation/create', async ({ params }) => {
    const removing = params.message.includes('To remove')
    if (removing && holdNextPrompt) {
      holdNextPrompt = false
      promptShown.resolve()
      await releasePrompt.promise
    }
    const content: Record<string, string> = removing ? { printer: typedId } : { address: moonraker.url }
    return { action: 'accept', content }
  })
  const connect = (client: Client) => client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('src/cli.ts')],
    cwd: home,
    env: { HOME: home, USERPROFILE: home },
  }))
  const call = (client: Client, name: string, args: Record<string, string> = {}) =>
    client.callTool({ name, arguments: args })
  const printers = async (client: Client) => {
    const result = await call(client, 'list_printers')
    return JSON.parse((result.content as { text: string }[])[0]!.text)
      .map(({ printer }: { printer: string }) => printer)
  }
  try {
    await Promise.all([connect(first), connect(second)])
    expect(await printers(first)).toEqual([])
    expect((await call(first, 'add_printer')).isError).toBe(true)
    const added = await Promise.all([
      call(first, 'add_printer', { name: 'one', address: moonraker.url }),
      call(second, 'add_printer', { name: 'two' }),
    ])
    expect(added.map((result) => result.isError)).toEqual([false, false])
    expect(await printers(first)).toEqual(['one', 'two'])
    const saved = await call(second, 'list_printers')
    expect(JSON.parse((saved.content as { text: string }[])[0]!.text)).toMatchObject([
      { printer: 'one', url: moonraker.url },
      { printer: 'two', url: moonraker.url },
    ])

    expect((await call(first, 'remove_printer', { printer: 'one' })).isError).toBe(true)
    expect((await call(second, 'remove_printer', { printer: 'one' })).isError).toBe(true)
    expect(await printers(first)).toEqual(['one', 'two'])
    typedId = 'one'
    expect((await call(second, 'remove_printer', { printer: 'one' })).isError).toBe(false)
    expect(await printers(first)).toEqual(['two'])

    typedId = 'two'
    holdNextPrompt = true
    const stale = call(second, 'remove_printer', { printer: 'two' })
    await promptShown.promise
    expect((await call(second, 'remove_printer', { printer: 'two' })).isError).toBe(false)
    expect(await printers(first)).toEqual([])
    expect((await call(first, 'add_printer', { name: 'two', address: moonraker.url })).isError).toBe(false)
    releasePrompt.resolve()
    expect((await stale).isError).toBe(true)
    expect(await printers(first)).toEqual(['two'])
  } finally {
    releasePrompt.resolve()
    await Promise.all([first.close(), second.close()])
    await moonraker.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('add_printer elicits only missing fields and validates the submitted name', async () => {
  const home = await mkdtemp(join(tmpdir(), 'topsail-test-'))
  const moonraker = await FakeMoonraker.start()
  const client = new Client(
    { name: 'test', version: '1' },
    { capabilities: { elicitation: { form: {} } } },
  )
  let form: string[] = []
  let answer: Record<string, string> = {}
  client.setRequestHandler('elicitation/create', async ({ params }) => {
    if (params.mode === 'url') throw new Error('Expected an elicitation form.')
    form = Object.keys(params.requestedSchema.properties).sort()
    return { action: 'accept', content: answer }
  })
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/cli.ts')],
      env: { HOME: home, USERPROFILE: home },
    }))
    const scenarios: { args: Record<string, string>; response: Record<string, string> }[] = [
      { args: {}, response: { name: 'from-form', address: moonraker.url } },
      { args: { name: 'name-only' }, response: { address: moonraker.url } },
      { args: { address: moonraker.url }, response: { name: 'address-only' } },
    ]
    for (const { args, response } of scenarios) {
      answer = response
      form = []
      const result = await client.callTool({ name: 'add_printer', arguments: args })
      expect(result.isError).toBe(false)
      expect(form).toEqual(Object.keys(answer).sort())
    }

    answer = { name: 'Invalid name' }
    const rejected = await client.callTool({ name: 'add_printer', arguments: { address: moonraker.url } })
    expect(rejected.isError).toBe(true)
    expect(rejected.content).toEqual([{ type: 'text', text: expect.stringContaining('lowercase') }])
    answer = { address: 'ftp://printer.local' }
    const invalidAddress = await client.callTool({ name: 'add_printer', arguments: { name: 'bad-address' } })
    expect(invalidAddress.isError).toBe(true)
    expect(invalidAddress.content).toEqual([{ type: 'text', text: expect.stringMatching(/^address: /) }])
    const listed = await client.callTool({ name: 'list_printers', arguments: {} })
    const printers = JSON.parse((listed.content as { text: string }[])[0]!.text)
    expect(printers.map(({ printer }: { printer: string }) => printer).sort()).toEqual(['address-only', 'from-form', 'name-only'])
  } finally {
    await client.close()
    await moonraker.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('closing stdin exits the CLI with a Moonraker connection open', async () => {
  const home = await mkdtemp(join(tmpdir(), 'topsail-test-'))
  const moonraker = await FakeMoonraker.start()
  new PrinterStore(join(home, '.config', 'topsail', 'printers.sqlite')).add('printer', moonraker.url)
  const child = spawn(process.execPath, [resolve('src/cli.ts')], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ['pipe', 'ignore', 'inherit'],
  })
  const exited = once(child, 'exit')
  try {
    await expect.poll(() => moonraker.called('printer.objects.subscribe')).toBe(true)
    child.stdin.end()
    await expect.poll(() => child.exitCode, { timeout: 2000 }).toBe(0)
  } finally {
    child.kill()
    await exited
    await moonraker.close()
    await rm(home, { recursive: true, force: true })
  }
})
