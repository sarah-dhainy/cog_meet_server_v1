// Runs the server API against a real LiveKit server, with real participants
// joining through @livekit/rtc-node. Covers the parts a fake engine can't prove:
// server-side enforcement of S4, delivery of S5 data, hidden participants (C8),
// rejoin rights (T4), the S2 "room deleted" reason, and engine → app webhooks.
//
//   npm run test:livekit
//
// LiveKit: either set LIVEKIT_BIN to a livekit-server binary (the test starts
// it with a config that sends webhooks back here), or start one yourself
// (`docker run ... livekit/livekit-server --dev`) and leave LIVEKIT_BIN unset;
// then the webhook test runs only if that LiveKit already posts its webhooks to
// http://<this machine>:18080/internal/livekit/webhook and LIVEKIT_WEBHOOK_TESTS=1.

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AudioFrame,
  AudioSource,
  DisconnectReason,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
  dispose,
} from '@livekit/rtc-node';
import { TokenVerifier } from 'livekit-server-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/app.js';
import { LiveKitEngine } from '../src/media/livekit.engine.js';
import { signRequestToken } from '../src/tenants/request-token.js';
import { bodySha256 } from '../src/webhooks/webhooks.signing.js';
import type { WebhookBody } from '../src/webhooks/webhooks.types.js';
import { SECRET_A, memoryLogger, testTenants } from './helpers.js';

const LK_HTTP = process.env.LIVEKIT_URL ?? 'http://127.0.0.1:7880';
const LK_WS = LK_HTTP.replace(/^http/, 'ws');
const LK_KEY = process.env.LIVEKIT_API_KEY ?? 'devkey';
const LK_SECRET = process.env.LIVEKIT_API_SECRET ?? 'secret';
const API_PORT = 18080;
const APP_HOOK_PORT = 18081;
const WEBHOOKS = Boolean(process.env.LIVEKIT_BIN) || process.env.LIVEKIT_WEBHOOK_TESTS === '1';

let livekit: ChildProcess | undefined;
let app: App;
let appHook: Server;
const received: { body: string; authorization: string | undefined }[] = [];
const rooms: Room[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => Promise<T | undefined> | T | undefined, timeoutMs = 10_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(100);
  }
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${API_PORT}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await signRequestToken('edulab-key', SECRET_A)}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    json: (await res.json()) as { success: boolean; message: string; data: any; errors: any },
  };
}

async function joinRoom(room: string, identity: string, extra: Record<string, unknown> = {}): Promise<Room> {
  const t = await api('POST', `/v1/rooms/${room}/tokens`, { identity, name: identity, ...extra });
  expect(t.status).toBe(201);
  const r = new Room();
  await r.connect(t.json.data.url, t.json.data.token, { autoSubscribe: true, dynacast: false });
  rooms.push(r);
  return r;
}

async function publishMic(r: Room) {
  const source = new AudioSource(48_000, 1);
  const track = LocalAudioTrack.createAudioTrack('mic', source);
  const opts = new TrackPublishOptions();
  opts.source = TrackSource.SOURCE_MICROPHONE;
  const pub = await r.localParticipant!.publishTrack(track, opts);
  void source.captureFrame(new AudioFrame(new Int16Array(480), 48_000, 1, 480));
  return pub;
}

beforeAll(async () => {
  if (process.env.LIVEKIT_BIN) {
    const dir = mkdtempSync(join(tmpdir(), 'cogmeet-lk-'));
    const config = join(dir, 'livekit.yaml');
    writeFileSync(
      config,
      [
        'port: 7880',
        'bind_addresses: ["127.0.0.1"]',
        'rtc: { tcp_port: 7881, port_range_start: 50000, port_range_end: 50100, use_external_ip: false, node_ip: 127.0.0.1 }',
        `keys: { ${LK_KEY}: ${LK_SECRET} }`,
        `webhook: { api_key: ${LK_KEY}, urls: ["http://127.0.0.1:${API_PORT}/internal/livekit/webhook"] }`,
        'logging: { level: warn }',
      ].join('\n'),
    );
    livekit = spawn(process.env.LIVEKIT_BIN, ['--config', config, '--dev'], { stdio: 'ignore' });
  }
  const engine = new LiveKitEngine(LK_HTTP, LK_KEY, LK_SECRET);
  await until(
    async () =>
      engine.listRooms().then(
        () => true,
        () => undefined,
      ),
    15_000,
  );

  const tenants = testTenants();
  tenants[0]!.plan = { maxParticipantsPerRoom: 10, maxRoomMinutes: 60 };
  tenants[0]!.projects[0]!.webhookUrl = `http://127.0.0.1:${APP_HOOK_PORT}/hook`;

  appHook = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      received.push({ body, authorization: req.headers.authorization });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => appHook.listen(APP_HOOK_PORT, '127.0.0.1', r));

  app = await createApp({
    config: {
      COGMEET_PUBLIC_URL: LK_WS,
      COGMEET_TOKEN_TTL_MINUTES: 240,
      COGMEET_RATE_LIMIT_PER_MINUTE: 10_000,
      COGMEET_WEBHOOK_MAX_ATTEMPTS: 3,
    },
    tenants,
    engine,
    logger: memoryLogger().logger,
  });
  await app.api.listen({ host: '127.0.0.1', port: API_PORT });
}, 30_000);

afterAll(async () => {
  for (const r of rooms) await r.disconnect().catch(() => {});
  await app?.api.close();
  await new Promise((r) => appHook?.close(r));
  livekit?.kill();
  await dispose();
});

describe('against a real LiveKit server', () => {
  const ROOM = `it-${Date.now()}`;

  it('S1 creates the room in LiveKit under the tenant prefix', async () => {
    const res = await api('POST', '/v1/rooms', { name: ROOM, empty_timeout: 600 });
    expect(res.status).toBe(201);
    const lk = await new LiveKitEngine(LK_HTTP, LK_KEY, LK_SECRET).getRoom(`light-school:edulab:${ROOM}`);
    expect(lk?.emptyTimeoutSeconds).toBe(600);
  });

  it('a student joins locked: publishing the mic is refused by the server', async () => {
    const student = await joinRoom(ROOM, 'user-7', { role: 'student' });
    await expect(publishMic(student)).rejects.toThrow();
    const list = await api('GET', `/v1/rooms/${ROOM}/participants`);
    const p = list.json.data.participants.find((x: { identity: string }) => x.identity === 'user-7');
    expect(p.attributes).toEqual({ role: 'student' });
    expect(p.permission.can_publish).toBe(false);
  });

  it('S4: allow the mic, publish, then revoke it: the server removes the track within a second', async () => {
    const student = rooms.at(-1)!;
    const allow = await api('PUT', `/v1/rooms/${ROOM}/participants/user-7`, {
      permission: {
        can_publish: true,
        can_publish_sources: ['microphone'],
        can_subscribe: true,
        can_publish_data: true,
      },
    });
    expect(allow.status).toBe(200);
    await sleep(300); // let the client receive its new permissions
    await publishMic(student);
    await until(async () => {
      const l = await api('GET', `/v1/rooms/${ROOM}/participants`);
      return (
        l.json.data.participants.find((x: { identity: string }) => x.identity === 'user-7')?.tracks.length === 1 ||
        undefined
      );
    });

    const revokedAt = Date.now();
    await api('PUT', `/v1/rooms/${ROOM}/participants/user-7`, {
      permission: { can_publish: false, can_publish_sources: [], can_subscribe: true, can_publish_data: true },
    });
    await until(async () => {
      const l = await api('GET', `/v1/rooms/${ROOM}/participants`);
      return (
        l.json.data.participants.find((x: { identity: string }) => x.identity === 'user-7')?.tracks.length === 0 ||
        undefined
      );
    }, 3000);
    expect(Date.now() - revokedAt).toBeLessThan(1500);
  });

  it('T4: rejoining with a new token keeps the revoked rights', async () => {
    await api('PUT', `/v1/rooms/${ROOM}/participants/user-7`, {
      permission: {
        can_publish: true,
        can_publish_sources: ['microphone'],
        can_subscribe: true,
        can_publish_data: true,
      },
    });
    const again = await api('POST', `/v1/rooms/${ROOM}/tokens`, {
      identity: 'user-7',
      name: 'user-7',
      role: 'student',
    });
    expect(again.json.data.permission.can_publish_sources).toEqual(['microphone']);
    const claims = await new TokenVerifier(LK_KEY, LK_SECRET).verify(again.json.data.token);
    expect(claims.video?.canPublish).toBe(true);
    expect(claims.attributes).toEqual({ role: 'student' });
    expect(claims.exp! - claims.nbf!).toBeGreaterThanOrEqual(4 * 3600 - 5);
  });

  it('S5: a chat message reaches the room on topic "chat"', async () => {
    const student = rooms.at(-1)!;
    const got = new Promise<{ text: string; topic: string | undefined }>((resolve) => {
      student.on(RoomEvent.DataReceived, (payload, _p, _k, topic) =>
        resolve({ text: new TextDecoder().decode(payload), topic }),
      );
    });
    await api('POST', `/v1/rooms/${ROOM}/data`, { topic: 'chat', payload: { from: 'user-1', text: 'Welcome' } });
    const msg = await Promise.race([got, sleep(5000).then(() => undefined)]);
    expect(msg).toEqual({ text: '{"from":"user-1","text":"Welcome"}', topic: 'chat' });
  });

  it('C8: a hidden parent is not visible to the others', async () => {
    const parent = await joinRoom(ROOM, 'user-9', { role: 'parent', hidden: true });
    await sleep(500);
    const student = rooms[0]!;
    expect([...student.remoteParticipants.keys()]).not.toContain('user-9');
    const list = await api('GET', `/v1/rooms/${ROOM}/participants`);
    const p = list.json.data.participants.find((x: { identity: string }) => x.identity === 'user-9');
    expect(p).toMatchObject({ hidden: true, permission: { can_publish: false, can_publish_data: false } });
    expect(parent.isConnected).toBe(true);
  });

  it('S2: deleting the room disconnects everyone with ROOM_DELETED', async () => {
    const student = rooms[0]!;
    const reason = new Promise<DisconnectReason>((resolve) => student.on(RoomEvent.Disconnected, resolve));
    const res = await api('DELETE', `/v1/rooms/${ROOM}`);
    expect(res.json.message).toBe('room_deleted');
    expect(await Promise.race([reason, sleep(5000).then(() => undefined)])).toBe(DisconnectReason.ROOM_DELETED);
  });

  it.runIf(WEBHOOKS)('W1–W3: LiveKit events reach the app as signed cog_meet webhooks', async () => {
    const events = await until(() => {
      const names = received.map((r) => (JSON.parse(r.body) as WebhookBody).event);
      return ['room_started', 'participant_joined', 'participant_left', 'room_finished'].every((e) =>
        names.includes(e as WebhookBody['event']),
      )
        ? names
        : undefined;
    }, 15_000);
    expect(events.length).toBeGreaterThanOrEqual(4);
    for (const r of received) {
      const body = JSON.parse(r.body) as WebhookBody;
      expect(body).toMatchObject({ tenant: 'light-school', project: 'edulab', room: { name: ROOM } });
      const claims = await new TokenVerifier('edulab-key', SECRET_A).verify(r.authorization ?? '');
      expect(claims.sha256).toBe(bodySha256(r.body));
    }
    expect(new Set(received.map((r) => JSON.parse(r.body).id)).size).toBe(received.length);
  });
});
