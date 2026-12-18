import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SECRET_A, SECRET_B, memoryLogger, testConfig, testTenants } from '../../tests/helpers.js';
import { createApp, type App } from '../app.js';
import { FakeEngine } from '../media/fake.engine.js';
import { signRequestToken } from '../tenants/request-token.js';

let app: App;
let engine: FakeEngine;
let lines: Record<string, unknown>[];
let webhookCalls: string[];

const asEdulab = async () => ({ authorization: `Bearer ${await signRequestToken('edulab-key', SECRET_A)}` });
const asOther = async () => ({ authorization: `Bearer ${await signRequestToken('other-key', SECRET_B)}` });

beforeEach(async () => {
  engine = new FakeEngine();
  const mem = memoryLogger();
  lines = mem.lines;
  webhookCalls = [];
  app = await createApp({
    config: testConfig,
    tenants: testTenants(),
    engine,
    logger: mem.logger,
    webhookOptions: {
      fetch: async (_url, init) => {
        webhookCalls.push(init.body);
        return { status: 200 };
      },
      schedule: () => {},
    },
  });
});

afterEach(async () => {
  await app.api.close();
});

describe('envelopes and auth (S6, conventions §9)', () => {
  it('health needs no auth', async () => {
    const res = await app.api.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, message: 'ok', data: { status: 'up' } });
  });

  it('every /v1 route refuses a call with no token: 401 unauthorized', async () => {
    for (const [method, url] of [
      ['POST', '/v1/rooms'],
      ['GET', '/v1/rooms'],
      ['DELETE', '/v1/rooms/x'],
      ['GET', '/v1/rooms/x/participants'],
      ['PUT', '/v1/rooms/x/participants/u'],
      ['POST', '/v1/rooms/x/data'],
      ['POST', '/v1/rooms/x/tokens'],
    ] as const) {
      const res = await app.api.inject({ method, url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json()).toMatchObject({ success: false, message: 'unauthorized' });
    }
  });

  it('creates a room: 201 with the success envelope in snake_case', async () => {
    const res = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms',
      headers: await asEdulab(),
      payload: { name: 'lesson-42', empty_timeout: 600 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      success: true,
      message: 'room_created',
      data: { room: { name: 'lesson-42', empty_timeout: 600, max_participants: 3, num_participants: 0 } },
    });
  });

  it('invalid input: 422 validation_failed with errors per field', async () => {
    const res = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms',
      headers: await asEdulab(),
      payload: { name: 'has spaces', extra: 1 },
    });
    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.message).toBe('validation_failed');
    expect(Object.keys(body.errors)).toEqual(expect.arrayContaining(['name']));
  });

  it('publishing without naming sources is refused (LiveKit would allow every source)', async () => {
    await app.api.inject({ method: 'POST', url: '/v1/rooms', headers: await asEdulab(), payload: { name: 'r' } });
    const res = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/r/tokens',
      headers: await asEdulab(),
      payload: {
        identity: 'user-1',
        permission: { can_publish: true, can_publish_sources: [], can_subscribe: true, can_publish_data: true },
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().errors).toHaveProperty('permission.can_publish_sources');
  });

  it('plan limit: 409 limit_reached', async () => {
    const res = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms',
      headers: await asEdulab(),
      payload: { name: 'r', max_participants: 50 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      message: 'limit_reached',
      errors: { limit: 'max_participants_per_room', allowed: 3 },
    });
  });

  it("another project's key gets 404 for this project's room", async () => {
    await app.api.inject({
      method: 'POST',
      url: '/v1/rooms',
      headers: await asEdulab(),
      payload: { name: 'lesson-42' },
    });
    const res = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/lesson-42/tokens',
      headers: await asOther(),
      payload: { identity: 'intruder' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe('room_not_found');
  });

  it('unknown route: 404 not_found envelope', async () => {
    const res = await app.api.inject({ method: 'GET', url: '/v2/nothing' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, message: 'not_found', errors: {} });
  });
});

describe('the pilot flow through the API', () => {
  it('create → teacher and student tokens → allow mic → chat → end', async () => {
    const h = await asEdulab();
    await app.api.inject({ method: 'POST', url: '/v1/rooms', headers: h, payload: { name: 'lesson-42' } });

    const teacher = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/lesson-42/tokens',
      headers: h,
      payload: {
        identity: 'user-1',
        name: 'Ms Rana',
        role: 'teacher',
        permission: {
          can_publish: true,
          can_publish_sources: ['microphone', 'camera', 'screen_share'],
          can_subscribe: true,
          can_publish_data: true,
        },
      },
    });
    expect(teacher.statusCode).toBe(201);
    expect(teacher.json().data).toMatchObject({
      url: 'ws://localhost:7880',
      room: 'lesson-42',
      identity: 'user-1',
      hidden: false,
    });

    const student = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/lesson-42/tokens',
      headers: h,
      payload: { identity: 'user-7', name: 'Lina', role: 'student' },
    });
    expect(student.json().data.permission).toEqual({
      can_publish: false,
      can_publish_sources: [],
      can_subscribe: true,
      can_publish_data: true,
    });
    engine.connect('light-school:edulab:lesson-42', engine.tokens.at(-1)!);
    expect(engine.tokens.at(-1)!.attributes).toEqual({ role: 'student' });

    const allow = await app.api.inject({
      method: 'PUT',
      url: '/v1/rooms/lesson-42/participants/user-7',
      headers: h,
      payload: {
        permission: {
          can_publish: true,
          can_publish_sources: ['microphone'],
          can_subscribe: true,
          can_publish_data: true,
        },
      },
    });
    expect(allow.statusCode).toBe(200);
    expect(allow.json().data.participant.permission.can_publish_sources).toEqual(['microphone']);

    const list = await app.api.inject({ method: 'GET', url: '/v1/rooms/lesson-42/participants', headers: h });
    expect(list.json().data.participants.map((p: { identity: string }) => p.identity)).toEqual(['user-7']);

    const chat = await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/lesson-42/data',
      headers: h,
      payload: { topic: 'chat', payload: { from: 'user-1', text: 'Welcome' } },
    });
    expect(chat.json()).toMatchObject({ message: 'data_sent', data: { topic: 'chat' } });
    expect(engine.sentData[0]?.payload).toBe('{"from":"user-1","text":"Welcome"}');

    const end = await app.api.inject({ method: 'DELETE', url: '/v1/rooms/lesson-42', headers: h });
    expect(end.json()).toEqual({ success: true, message: 'room_deleted', data: { room: 'lesson-42' } });
  });
});

describe('logging and tracing (conventions §11)', () => {
  it('echoes a valid X-Trace-Id and writes one http.request.completed line with it', async () => {
    const res = await app.api.inject({
      method: 'GET',
      url: '/v1/rooms',
      headers: { ...(await asEdulab()), 'x-trace-id': 'trace-abc-123' },
    });
    expect(res.headers['x-trace-id']).toBe('trace-abc-123');
    const done = lines.filter((l) => l.event === 'http.request.completed');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      trace_id: 'trace-abc-123',
      level: 'info',
      service: 'server',
      app: 'cog-meet',
      tenant: 'light-school',
      project: 'edulab',
      method: 'GET',
      path: '/v1/rooms',
      status: 200,
    });
    expect(typeof done[0]!.duration_ms).toBe('number');
    expect(typeof done[0]!.timestamp).toBe('string');
  });

  it('logs 4xx as warning and never logs the bearer token', async () => {
    const h = await asEdulab();
    await app.api.inject({ method: 'GET', url: '/v1/rooms/missing/participants', headers: h });
    const done = lines.find((l) => l.event === 'http.request.completed');
    expect(done).toMatchObject({
      level: 'warning',
      status: 404,
      path: '/v1/rooms/:room/participants',
      room: 'missing',
    });
    expect(JSON.stringify(lines)).not.toContain(h.authorization.slice(7));
  });

  it('a server error is 500 server_error and logged as exception.server_error', async () => {
    engine.listRooms = async () => {
      throw new Error('engine down');
    };
    const res = await app.api.inject({ method: 'GET', url: '/v1/rooms', headers: await asEdulab() });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ success: false, message: 'server_error', errors: {} });
    expect(lines.some((l) => l.event === 'exception.server_error' && l.level === 'error')).toBe(true);
    expect(lines.find((l) => l.event === 'http.request.completed')?.level).toBe('error');
  });
});

describe('engine webhooks in, app webhooks out (W1–W3)', () => {
  const body = JSON.stringify({
    id: 'EV_9',
    type: 'room_finished',
    createdAt: '2026-12-16T09:00:00Z',
    room: { name: 'light-school:edulab:lesson-42', numParticipants: 0 },
  });

  it('refuses an unsigned engine webhook', async () => {
    const res = await app.api.inject({
      method: 'POST',
      url: '/internal/livekit/webhook',
      headers: { 'content-type': 'application/webhook+json' },
      payload: body,
    });
    expect(res.statusCode).toBe(401);
    expect(webhookCalls).toHaveLength(0);
  });

  it('forwards a verified engine event to the project as a signed webhook', async () => {
    const res = await app.api.inject({
      method: 'POST',
      url: '/internal/livekit/webhook',
      headers: { 'content-type': 'application/webhook+json', authorization: 'fake-ok' },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(webhookCalls[0]!)).toMatchObject({
      id: 'EV_9',
      event: 'room_finished',
      tenant: 'light-school',
      project: 'edulab',
      room: { name: 'lesson-42' },
    });

    const log = await app.api.inject({ method: 'GET', url: '/v1/webhooks/deliveries', headers: await asEdulab() });
    expect(log.json().data.deliveries[0]).toMatchObject({ id: 'EV_9', status: 'delivered' });
  });
});

describe('metrics (O2)', () => {
  it('exposes cogmeet_ metrics on the private metrics server', async () => {
    await app.api.inject({
      method: 'POST',
      url: '/v1/rooms',
      headers: await asEdulab(),
      payload: { name: 'lesson-42' },
    });
    await app.api.inject({
      method: 'POST',
      url: '/v1/rooms/lesson-42/tokens',
      headers: await asEdulab(),
      payload: { identity: 'user-7' },
    });
    const res = await app.metricsServer.inject({ method: 'GET', url: '/internal/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('cogmeet_rooms{tenant="light-school"} 1');
    expect(res.body).toContain('cogmeet_tokens_issued_total{tenant="light-school"} 1');
    expect(res.body).toContain('cogmeet_engine_up 1');
    expect(res.body).toContain('cogmeet_process_cpu_seconds_total');
    expect(res.body).toMatch(/cogmeet_http_requests_total\{method="POST",route="\/v1\/rooms",status="201"\} 1/);
    await app.metricsServer.close();
  });

  it('the public API does not serve metrics', async () => {
    const res = await app.api.inject({ method: 'GET', url: '/internal/metrics' });
    expect(res.statusCode).toBe(404);
  });
});
