import { z } from 'zod'
import type { Printer } from '../fleet.ts'
import { isPrinting } from './shared.ts'

// Names and centres come from the file, so one that isn't a plain token is
// left out: it could put prose in front of the model, or break out of the
// G-code that cancels it.
const nameSchema = z.string().regex(/^[\p{L}\p{N}_.+()&,@-]{1,128}$/u)
const statusSchema = z.object({
  objects: z.array(
    z.object({
      name: nameSchema.optional().catch(undefined),
      center: z.tuple([z.number(), z.number()]).optional().catch(undefined),
    }),
  ).catch([]),
  excluded_objects: z.array(z.string()).catch([]),
  current_object: z.string().nullable().catch(null),
})

export type PrintObject = {
  name: string
  center?: [x: number, y: number] | undefined
  state: 'cancelled' | 'printing now' | 'in print'
}

/** The current print's labelled objects; none when it isn't printing, as Klipper keeps the last print's. */
export function printObjects(printer: Printer): PrintObject[] {
  if (!isPrinting(printer)) return []
  const status = statusSchema.parse(printer.moonraker.objects.exclude_object ?? {})
  return status.objects.flatMap(({ name, center }) =>
    name === undefined
      ? []
      : [{
          name,
          center,
          state: status.excluded_objects.includes(name)
            ? 'cancelled'
            : status.current_object === name ? 'printing now' : 'in print',
        }],
  )
}

export const NO_OBJECTS =
  'No objects to cancel. It takes a print under way, [exclude_object] in Klipper\'s config, and a file sliced with labelled objects.'
