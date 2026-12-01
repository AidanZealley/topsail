import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Fleet } from '../fleet.ts'
import { printFacts } from '../print-facts.ts'
import { READ, picture, registerPrinterTool } from './shared.ts'

const thumbnailsSchema = z.object({
  thumbnails: z.array(z.object({ width: z.number(), relative_path: z.string() })),
})

export function registerPreviewPrint(server: McpServer, fleet: Fleet): void {
  registerPrinterTool(
    server,
    fleet,
    'preview_print',
    {
      description:
        "Show the picture the slicer put in a G-code file on the printer, with what it recorded: material, temperatures, height and time. Both come from the file, so they help catch the wrong file, but don't show it's safe.",
      annotations: READ,
      input: { filename: z.string().min(1).describe('Path from list_files or filename from upload_gcode.') },
    },
    async (printer, { filename }) => {
      // Moonraker reads both from the file, and refuses one that isn't there.
      const metadata = await printer.moonraker.call('server.files.metadata', { filename }, 5000)
      const facts = (await printFacts(printer.moonraker, filename)) ?? 'The slicer recorded nothing Topsail reads.'
      const largest = thumbnailsSchema
        .safeParse(metadata)
        .data?.thumbnails.toSorted((a, b) => b.width - a.width)[0]
      // A thumbnail's path is relative to the folder its file is in.
      const folder = filename.slice(0, filename.lastIndexOf('/') + 1)
      const image = largest && (await printer.moonraker.download(folder + largest.relative_path))
      return {
        content: [
          { type: 'text', text: `${filename}: ${facts}${image ? '' : '\nThe file has no picture.'}` },
          ...(image ? [picture(image.bytes, image.type)] : []),
        ],
      }
    },
  )
}
