import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { printFacts } from '../print-facts.ts'
import { CONTROL, json, registerPrinterTool } from './shared.ts'

export function registerUploadGcode(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'upload_gcode',
    {
      description:
        'Upload a sliced G-code file to a printer. Returns the filename it was stored under and what the slicer recorded: material, temperatures, height and time. This never starts a print: use start_print with that filename.',
      annotations: CONTROL,
      input: {
        path: z
          .string()
          .refine(isAbsolute, 'Use an absolute path on the machine running Topsail.')
          .describe('Absolute path to a .gcode file on the machine running Topsail.'),
      },
    },
    async (printer, { path }) => {
      // Checked before opening, as opening a pipe or device could block.
      if (!/\.gcode$/i.test(path) || !(await lstat(path)).isFile()) {
        throw new Error('Choose a regular .gcode file.')
      }
      // Unique, as Moonraker replaces a file that has the same name.
      const stem = basename(path).slice(0, -6).replace(/[^\w. -]/g, '_').replace(/^\W+/, '').slice(0, 128)
      const filename = `${stem || 'print'}-${randomUUID().slice(0, 8)}.gcode`
      await printer.moonraker.upload(filename, await openAsBlob(path))
      return json({ printer: printer.name, filename, facts: await printFacts(printer.moonraker, filename) })
    },
  )
}
