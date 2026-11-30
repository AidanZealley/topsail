import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { READ, registerPrinterTool, text } from './shared.ts'

export function registerWebcamSnapshot(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'webcam_snapshot',
    {
      description: "Take a picture from one of the printer's webcams.",
      annotations: READ,
      input: {
        camera: z.string().optional().describe('Webcam name. Defaults to the first enabled one.'),
      },
    },
    async (printer, { camera }) => {
      const { webcams } = await printer.moonraker.call<{
        webcams: { name: string; enabled: boolean; snapshot_url: string }[]
      }>('server.webcams.list')
      const webcam = webcams.find((cam) =>
        camera === undefined ? cam.enabled : cam.name === camera,
      )
      if (!webcam?.snapshot_url) {
        return text(
          `No webcam found. Webcams: ${webcams.map((cam) => cam.name).join(', ') || 'none'}.`,
          true,
        )
      }
      // Relative snapshot URLs are served by the printer's web server, not Moonraker's port.
      const base = new URL(printer.moonraker.url)
      base.port = ''
      const response = await fetch(new URL(webcam.snapshot_url, base), {
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        return text(`The webcam answered ${response.status}.`, true)
      }
      return {
        content: [
          {
            type: 'image',
            mimeType: response.headers.get('content-type') ?? 'image/jpeg',
            data: Buffer.from(await response.arrayBuffer()).toString('base64'),
          },
        ],
      }
    },
  )
}
