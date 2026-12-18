import { TokenVerifier } from 'livekit-server-sdk';
import { describe, expect, it } from 'vitest';
import { SECRET_A, memoryLogger, testTenants } from '../../tests/helpers.js';
import type { EngineEvent } from '../media/media.engine.js';
import { MemoryTenantStore } from '../store/memory/tenants.memory.js';
import { WebhooksService, type Fetch } from './webhooks.service.js';
import { bodySha256 } from './webhooks.signing.js';
import type { WebhookBody } from './webhooks.types.js';

const event = (over: Partial<EngineEvent> = {}): EngineEvent => ({
  id: 'EV_1',
  type: 'participant_joined',
  createdAt: new Date('2026-12-16T08:00:05Z'),
  room: { name: 'light-school:edulab:lesson-42', createdAt: new Date('2026-12-16T08:00:00Z'), numParticipants: 1 },
  participant: {
    identity: 'user-7',
    name: 'Lina',
    joinedAt: new Date('2026-12-16T08:00:05Z'),
    attributes: { role: 'student' },
    disconnectReason: undefined,
  },
  ...over,
});

function setup(answers: number[]) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const timers: (() => void)[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return { status: answers.shift() ?? 200 };
  };
  const { logger, lines } = memoryLogger();
  const service = new WebhooksService(new MemoryTenantStore(testTenants()), logger, {
    fetch,
    schedule: (fn) => timers.push(fn),
    maxAttempts: 3,
  });
  // Run scheduled retries until nothing is left (signing is async, so wait between runs).
  const runTimers = async () => {
    for (let i = 0; i < 100 && (timers.length || service.pendingCount()); i++) {
      timers.shift()?.();
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { service, calls, lines, runTimers };
}

describe('W1 webhook body', () => {
  it('maps the engine room name to tenant, project and room', async () => {
    const { service, calls } = setup([200]);
    await service.handle(event(), 'trace-12345678');
    const body = JSON.parse(calls[0]!.body) as WebhookBody;
    expect(body).toEqual({
      id: 'EV_1',
      event: 'participant_joined',
      created_at: '2026-12-16T08:00:05.000Z',
      tenant: 'light-school',
      project: 'edulab',
      room: { name: 'lesson-42', created_at: '2026-12-16T08:00:00.000Z', num_participants: 1 },
      participant: {
        identity: 'user-7',
        name: 'Lina',
        joined_at: '2026-12-16T08:00:05.000Z',
        attributes: { role: 'student' },
        disconnect_reason: null,
      },
    });
    expect(calls[0]!.url).toBe('https://edulab.test/webhooks/cog-meet');
    expect(calls[0]!.headers['x-trace-id']).toBe('trace-12345678');
  });

  it('sends nothing for a project with no webhook_url or a room no project owns', async () => {
    const { service, calls } = setup([]);
    await service.handle(
      event({ room: { name: 'light-school:other-app:x', createdAt: undefined, numParticipants: 0 } }),
      't-00000001',
    );
    await service.handle(event({ room: { name: 'not-ours', createdAt: undefined, numParticipants: 0 } }), 't-00000002');
    expect(calls).toHaveLength(0);
  });
});

// How the app verifies a webhook: JWT with its key + secret, then the body hash.
async function verify(body: string, authorization: string | undefined, secret = SECRET_A): Promise<boolean> {
  const claims = await new TokenVerifier('edulab-key', secret).verify(authorization ?? '');
  return claims.sha256 === bodySha256(body);
}

describe('W2 signature', () => {
  it('verifies with the project key + secret, the same way LiveKit webhooks verify', async () => {
    const { service, calls } = setup([200]);
    await service.handle(event(), 't-00000003');
    const { body, headers } = calls[0]!;
    expect(headers.authorization).not.toMatch(/^Bearer /);
    expect(await verify(body, headers.authorization)).toBe(true);
  });

  it('fails if the body was changed or the secret is wrong', async () => {
    const { service, calls } = setup([200]);
    await service.handle(event(), 't-00000004');
    const { body, headers } = calls[0]!;
    expect(await verify(body.replace('Lina', 'Eve'), headers.authorization)).toBe(false);
    await expect(verify(body, headers.authorization, 'z'.repeat(40))).rejects.toThrow();
  });
});

describe('W3 retries', () => {
  it('retries with the same id until the app answers 2xx', async () => {
    const { service, calls, runTimers } = setup([500, 503, 200]);
    await service.handle(event(), 't-00000005');
    await runTimers();
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => JSON.parse(c.body).id))).toEqual(new Set(['EV_1']));
    expect(service.deliveries('light-school', 'edulab')[0]).toMatchObject({
      id: 'EV_1',
      status: 'delivered',
      attempts: 3,
      last_status: 200,
    });
  });

  it('gives up after maxAttempts and logs an error', async () => {
    const { service, calls, lines, runTimers } = setup([500, 500, 500, 500]);
    await service.handle(event(), 't-00000006');
    await runTimers();
    expect(calls).toHaveLength(3);
    expect(service.deliveries('light-school', 'edulab')[0]).toMatchObject({ status: 'failed', last_error: 'http_500' });
    expect(lines.some((l) => l.event === 'webhook.failed' && l.level === 'error')).toBe(true);
  });

  it('ignores the same event while it is still being delivered', async () => {
    const { service, calls } = setup([500]);
    await service.handle(event(), 't-00000007');
    await service.handle(event(), 't-00000007');
    expect(calls).toHaveLength(1);
    expect(service.pendingCount()).toBe(1);
  });

  it('never logs the secret or the signature', async () => {
    const { service, lines, runTimers } = setup([500, 200]);
    await service.handle(event(), 't-00000008');
    await runTimers();
    const all = JSON.stringify(lines);
    expect(all).not.toContain(SECRET_A);
    expect(all).not.toContain('eyJ'); // no JWT in the logs
  });
});
