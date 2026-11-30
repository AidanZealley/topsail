import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { z } from 'zod'

/**
 * What Topsail does when an agent asks for a gated action: run it, ask the
 * person through their MCP client first, or refuse.
 */
export const permissionSchema = z.enum(['allow', 'ask', 'deny'])
export type Permission = z.infer<typeof permissionSchema>

/**
 * Each gated action and its default. Emergency stop is never gated, and
 * reading status, files and snapshots never needs permission.
 */
const permissionsSchema = z.strictObject({
  /** Pause, resume and cancel. */
  control: permissionSchema.default('allow'),
  start_print: permissionSchema.default('ask'),
  /** Setting heater targets above 0. Klipper's own max_temp still applies; cooling is never gated. */
  heat: permissionSchema.default('allow'),
  /** Manual G-code accepted by the command screen. */
  gcode: permissionSchema.default('deny'),
  /** Klipper and firmware restarts. */
  restart: permissionSchema.default('ask'),
})

export type Permissions = z.infer<typeof permissionsSchema>

const xyz = z.tuple([z.number(), z.number(), z.number()])
const uploadLimits = z.strictObject({
  min: xyz.optional(),
  max: xyz.optional(),
  temperatures: z.strictObject({
    extruder: z.number().positive().optional(),
    bed: z.number().positive().optional(),
  }).optional(),
}).refine(({ min, max }) => !min || !max || min.every((value, index) => value < max[index]!), {
  message: 'Each minimum travel coordinate must be below its maximum.',
})

const printerSchema = z.strictObject({
  /** Moonraker's address, such as `http://voron.local:7125`. */
  url: z.url({ protocol: /^https?$/ }),
  api_key: z.string().min(1).optional(),
  /** Reads the API key from this environment variable instead. */
  api_key_env: z.string().min(1).optional(),
  permissions: permissionsSchema.prefault({}),
  upload: uploadLimits.optional(),
})

const fileSchema = z.strictObject({
  printers: z
    .record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), printerSchema)
    .refine((printers) => Object.keys(printers).length > 0, {
      message: 'Add at least one printer.',
    }),
})

export type PrinterConfig = {
  name: string
  url: string
  apiKey?: string
  permissions: Permissions
  upload?: z.infer<typeof uploadLimits>
}

export class ConfigError extends Error {}

const DEFAULT_PATHS = [
  'topsail.toml',
  join(homedir(), '.config', 'topsail', 'config.toml'),
]

/**
 * Reads printers from `path`, or from `MOONRAKER_URL` for a single printer
 * with default permissions, or from the first default path that exists.
 */
export async function loadConfig(
  path: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<PrinterConfig[]> {
  if (path) {
    return parseConfig(await readFile(path, 'utf8'), env)
  }
  if (env.MOONRAKER_URL) {
    return parseConfig(
      `[printers.printer]\nurl = ${JSON.stringify(env.MOONRAKER_URL)}\napi_key_env = "MOONRAKER_API_KEY"`,
      env,
    )
  }
  for (const candidate of DEFAULT_PATHS) {
    const text = await readFile(candidate, 'utf8').catch(() => undefined)
    if (text !== undefined) {
      return parseConfig(text, env)
    }
  }
  throw new ConfigError(
    `No printers configured. Pass --config, set MOONRAKER_URL, or create ${DEFAULT_PATHS.join(' or ')}.`,
  )
}

export function parseConfig(
  text: string,
  env: NodeJS.ProcessEnv,
): PrinterConfig[] {
  const parsed = fileSchema.safeParse(parse(text))
  if (!parsed.success) {
    throw new ConfigError(z.prettifyError(parsed.error))
  }
  return Object.entries(parsed.data.printers).map(([name, printer]) => ({
    name,
    url: printer.url,
    apiKey:
      printer.api_key ??
      (printer.api_key_env ? env[printer.api_key_env] : undefined),
    permissions: printer.permissions,
    upload: printer.upload,
  }))
}
