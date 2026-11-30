import { z } from 'zod'

/**
 * What Topsail does when an agent asks for a gated action: run it, ask the
 * person through their MCP client first, or refuse.
 */
const permissionSchema = z.enum(['allow', 'ask', 'deny'])
export type Permission = z.infer<typeof permissionSchema>

/**
 * Each gated action and its default. Emergency stop is never gated, and
 * reading status, files and snapshots never needs permission.
 */
export const permissionsSchema = z.strictObject({
  /** Pause, resume and cancel. */
  control: permissionSchema.default('allow'),
  start_print: permissionSchema.default('ask'),
  /** Setting heater targets above 0. Klipper's own max_temp still applies; cooling is never gated. */
  heat: permissionSchema.default('allow'),
  /** Klipper and firmware restarts. */
  restart: permissionSchema.default('ask'),
})

export type Permissions = z.infer<typeof permissionsSchema>
