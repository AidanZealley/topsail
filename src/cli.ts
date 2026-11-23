#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { ConfigError, loadConfig } from './config.ts'
import { Fleet } from './fleet.ts'
import { serveHttp } from './http.ts'
import { createServer, VERSION } from './server.ts'

const USAGE = `Usage: topsail [--config <file>] [--http] [--host <address>] [--port <port>]

Serves MCP over stdio, or over HTTP at /mcp with --http.
Set TOPSAIL_TOKEN to require a bearer token; it's required off loopback.
Without --config, reads MOONRAKER_URL (and MOONRAKER_API_KEY), then
./topsail.toml, then ~/.config/topsail/config.toml.`

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    http: { type: 'boolean', default: false },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8765' },
    help: { type: 'boolean', default: false },
    version: { type: 'boolean', default: false },
  },
})

if (values.help || values.version) {
  console.log(values.help ? USAGE : VERSION)
  process.exit(0)
}

try {
  const fleet = new Fleet(await loadConfig(values.config, process.env), VERSION)
  fleet.start()
  if (values.http) {
    await serveHttp(fleet, {
      host: values.host,
      port: Number(values.port),
      token: process.env.TOPSAIL_TOKEN || undefined,
    })
    console.error(`Topsail ${VERSION} serving http://${values.host}:${values.port}/mcp`)
  } else {
    // stdout carries the protocol; logs go to stderr.
    serveStdio(() => createServer(fleet))
  }
} catch (error) {
  console.error(error instanceof ConfigError ? `Config: ${error.message}` : error)
  process.exit(1)
}
