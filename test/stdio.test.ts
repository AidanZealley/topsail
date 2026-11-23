import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, test } from 'vitest'
import { FakeMoonraker } from './fake-moonraker.ts'

test.each(['legacy', 'auto'] as const)('the CLI serves stdio from MOONRAKER_URL and asks before starting a print (%s)', async (mode) => {
  const moonraker = await FakeMoonraker.start()
  moonraker.apiKey = 'key'
  const client = new Client(
    { name: 'test', version: '1' },
    { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode } },
  )
  client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { approve: true } }))
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/cli.ts'],
      env: { MOONRAKER_URL: moonraker.url, MOONRAKER_API_KEY: 'key' },
    }),
  )
  try {
    await expect.poll(async () => {
      const result = await client.callTool({ name: 'list_printers', arguments: {} })
      return JSON.parse((result.content as { text: string }[])[0]!.text)[0].connection
    }).toBe('ready')

    const result = await client.callTool({ name: 'start_print', arguments: { filename: 'benchy.gcode' } })
    expect(result.isError).toBeFalsy()
    expect(moonraker.called('printer.print.start')).toBe(true)
  } finally {
    await client.close()
    await moonraker.close()
  }
})
