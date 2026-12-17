#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { Fleet } from './fleet.ts'
import { PrinterStore } from './printer-store.ts'
import { createServer, VERSION } from './server.ts'

const USAGE = `Usage: topsail [--help] [--version]

Serves MCP over stdio.
Printers are managed through MCP and saved to ~/.config/topsail/printers.sqlite.`

const { values } = parseArgs({
  options: {
    help: { type: 'boolean', default: false },
    version: { type: 'boolean', default: false },
  },
})

if (values.help || values.version) {
  console.log(values.help ? USAGE : VERSION)
  process.exit(0)
}

try {
  const fleet = new Fleet(new PrinterStore(), VERSION)
  fleet.start()
  process.stdin.once('end', () => fleet.close())
  // stdout carries the protocol; logs go to stderr.
  serveStdio(({ era }) => createServer(fleet, era))
} catch (error) {
  console.error(error)
  process.exit(1)
}
