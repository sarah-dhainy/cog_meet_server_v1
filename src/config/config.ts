import { z } from 'zod';

// Every key the server reads. docs/conventions.md §10: refuse to start if one is
// missing or malformed, and say which one.
const schema = z
  .object({
    COGMEET_ENV: z.enum(['production', 'staging', 'local']),
    COGMEET_PUBLIC_URL: z.string().regex(/^wss?:\/\/[^\s]+$/, 'must start with ws:// or wss://'),
    COGMEET_API_HOST: z.string().min(1).default('0.0.0.0'),
    COGMEET_API_PORT: z.coerce.number().int().min(1).max(65535),
    COGMEET_METRICS_HOST: z.string().min(1).default('127.0.0.1'),
    COGMEET_METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
    COGMEET_TENANTS_FILE: z.string().min(1),
    COGMEET_LIVEKIT_URL: z.string().regex(/^https?:\/\/[^\s]+$/, 'must start with http:// or https://'),
    COGMEET_LIVEKIT_API_KEY: z.string().min(1),
    COGMEET_LIVEKIT_API_SECRET: z.string().min(1),
    COGMEET_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(240),
    COGMEET_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(600),
    COGMEET_WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(15),
    COGMEET_ROOM_SWEEP_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
    LOG_APP: z.string().regex(/^[a-z0-9-]+$/, 'lowercase letters, digits and dashes only'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warning', 'error']).default('info'),
  })
  .superRefine((c, ctx) => {
    if (c.COGMEET_ENV !== 'local') {
      if (c.COGMEET_LIVEKIT_API_SECRET.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['COGMEET_LIVEKIT_API_SECRET'],
          message: 'must be at least 32 characters outside local',
        });
      }
      if (!c.COGMEET_PUBLIC_URL.startsWith('wss://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['COGMEET_PUBLIC_URL'],
          message: 'must use wss:// outside local',
        });
      }
    }
  });

export type Config = z.infer<typeof schema>;

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n  ${problems.join('\n  ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => {
      const key = i.path.join('.') || '(config)';
      const value = i.path.length === 1 ? env[String(i.path[0])] : undefined;
      return value === undefined || value === '' ? `${key}: missing` : `${key}: ${i.message}`;
    });
    throw new ConfigError(problems);
  }
  return result.data;
}
