import { Writable } from 'node:stream';
import { createLogger } from '../src/observability/logger.js';
import type { Tenant } from '../src/tenants/tenants.types.js';

export const SECRET_A = 'a'.repeat(40);
export const SECRET_B = 'b'.repeat(40);
export const SECRET_C = 'c'.repeat(40);

/** Two tenants; light-school has two projects, so isolation can be tested both ways. */
export function testTenants(): Tenant[] {
  return [
    {
      slug: 'light-school',
      name: 'Light School',
      plan: { maxParticipantsPerRoom: 3, maxRoomMinutes: 60 },
      projects: [
        {
          slug: 'edulab',
          name: 'EduLab',
          webhookUrl: 'https://edulab.test/webhooks/cog-meet',
          keys: [{ id: 'edulab-key', secret: SECRET_A }],
        },
        { slug: 'other-app', name: 'Other app', keys: [{ id: 'other-key', secret: SECRET_B }] },
      ],
    },
    {
      slug: 'acme',
      name: 'Acme',
      plan: { maxParticipantsPerRoom: 100, maxRoomMinutes: 240 },
      projects: [{ slug: 'meet', name: 'Acme Meet', keys: [{ id: 'acme-key', secret: SECRET_C }] }],
    },
  ];
}

/** A logger that keeps every line, so tests can check what was logged. */
export function memoryLogger(): { logger: ReturnType<typeof createLogger>; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, done) {
      for (const l of chunk.toString().split('\n').filter(Boolean))
        lines.push(JSON.parse(l) as Record<string, unknown>);
      done();
    },
  });
  return { logger: createLogger({ app: 'cog-meet', env: 'local', level: 'debug', destination }), lines };
}

export const testConfig = {
  COGMEET_PUBLIC_URL: 'ws://localhost:7880',
  COGMEET_TOKEN_TTL_MINUTES: 240,
  COGMEET_RATE_LIMIT_PER_MINUTE: 600,
  COGMEET_WEBHOOK_MAX_ATTEMPTS: 3,
};
