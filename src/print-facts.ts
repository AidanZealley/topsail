import { z } from 'zod'
import type { Moonraker } from './moonraker.ts'

// Each value comes from the file, so one that isn't plausible is left out:
// a file must not be able to put prose in front of the model or the person.
const positive = z.number().positive().optional().catch(undefined)
// 0 matters: a heater left off is a mistake worth seeing.
const temperature = z.number().min(0).optional().catch(undefined)
const metadataSchema = z.object({
  filament_type: z.string().regex(/^[\w+-]{1,16}(;[\w+-]{1,16}){0,15}$/).optional().catch(undefined),
  first_layer_extr_temp: temperature,
  first_layer_bed_temp: temperature,
  nozzle_diameter: positive,
  object_height: positive,
  estimated_time: positive,
})

/** What the slicer said about a stored file, on one line, if anything is known. */
export async function printFacts(moonraker: Moonraker, filename: string): Promise<string | undefined> {
  const metadata = await moonraker
    .call('server.files.metadata', { filename }, 5000)
    .catch(() => undefined)
  const { data: facts } = metadataSchema.safeParse(metadata)
  if (!facts) return undefined
  const minutes = Math.max(1, Math.round((facts.estimated_time ?? 0) / 60))
  return [
    facts.filament_type && [...new Set(facts.filament_type.split(';'))].join(' + '),
    facts.first_layer_extr_temp !== undefined && `nozzle ${facts.first_layer_extr_temp} °C (first layer)`,
    facts.first_layer_bed_temp !== undefined && `bed ${facts.first_layer_bed_temp} °C (first layer)`,
    facts.nozzle_diameter && `${facts.nozzle_diameter} mm nozzle`,
    facts.object_height && `${facts.object_height} mm tall`,
    facts.estimated_time && (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`),
  ].filter(Boolean).join(' · ') || undefined
}
