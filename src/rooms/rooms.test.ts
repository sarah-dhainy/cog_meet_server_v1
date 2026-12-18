import { beforeEach, describe, expect, it } from 'vitest';
import { memoryLogger, testTenants } from '../../tests/helpers.js';
import { DomainError } from '../errors.js';
import { FakeEngine } from '../media/fake.engine.js';
import type { Permission } from '../media/media.engine.js';
import { MemoryRightsStore } from '../store/memory/rights.memory.js';
import { MemoryTenantStore } from '../store/memory/tenants.memory.js';
import type { Caller } from '../tenants/tenants.types.js';
import { LOCKED, RoomsService } from './rooms.service.js';
import { RoomSweeper } from './rooms.sweeper.js';

const tenants = testTenants();
const edulab: Caller = { tenant: tenants[0]!, project: tenants[0]!.projects[0]!, keyId: 'edulab-key' };
const otherApp: Caller = { tenant: tenants[0]!, project: tenants[0]!.projects[1]!, keyId: 'other-key' };

const MIC: Permission = {
  canPublish: true,
  canPublishSources: ['microphone'],
  canSubscribe: true,
  canPublishData: true,
};
const TEACHER: Permission = {
  canPublish: true,
  canPublishSources: ['microphone', 'camera', 'screen_share', 'screen_share_audio'],
  canSubscribe: true,
  canPublishData: true,
};

let engine: FakeEngine;
let rooms: RoomsService;
let clock: Date;

beforeEach(() => {
  engine = new FakeEngine();
  clock = new Date('2026-12-16T08:00:00Z');
  engine.now = () => clock;
  rooms = new RoomsService(engine, new MemoryRightsStore(), {
    publicUrl: 'ws://localhost:7880',
    tokenTtlSeconds: 4 * 3600,
    now: () => clock,
  });
});

const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: DomainError) => e.code,
  );

describe('S1/S2 rooms', () => {
  it('creates a room under the tenant and project prefix, with S1 defaults', async () => {
    const room = await rooms.createRoom(edulab, { name: 'lesson-42' });
    expect(room.name).toBe('lesson-42');
    expect(room.emptyTimeoutSeconds).toBe(600);
    expect(room.maxParticipants).toBe(3); // the plan's cap
    expect(engine.rooms.has('light-school:edulab:lesson-42')).toBe(true);
  });

  it('refuses a room bigger than the plan', async () => {
    expect(await code(rooms.createRoom(edulab, { name: 'big', maxParticipants: 4 }))).toBe('limit_reached');
  });

  it('isolates projects: another project cannot see or delete the room', async () => {
    await rooms.createRoom(edulab, { name: 'lesson-42' });
    expect(await code(rooms.getRoom(otherApp, 'lesson-42'))).toBe('room_not_found');
    expect(await code(rooms.deleteRoom(otherApp, 'lesson-42'))).toBe('room_not_found');
    expect(await rooms.listRooms(otherApp)).toEqual([]);
    expect((await rooms.listRooms(edulab)).map((r) => r.name)).toEqual(['lesson-42']);
  });

  it('deletes a room; deleting again is room_not_found', async () => {
    await rooms.createRoom(edulab, { name: 'lesson-42' });
    await rooms.deleteRoom(edulab, 'lesson-42');
    expect(await code(rooms.deleteRoom(edulab, 'lesson-42'))).toBe('room_not_found');
  });
});

describe('T1–T4 tokens', () => {
  beforeEach(async () => {
    await rooms.createRoom(edulab, { name: 'lesson-42' });
  });

  it('students join locked by default, with role attribute and a 4 h lifetime', async () => {
    const t = await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-7',
      name: 'Lina',
      attributes: { role: 'student' },
      hidden: false,
    });
    expect(t.permission).toEqual(LOCKED);
    expect(t.expiresAt.toISOString()).toBe('2026-12-16T12:00:00.000Z');
    expect(t.url).toBe('ws://localhost:7880');
    const issued = engine.tokens.at(-1)!;
    expect(issued.room).toBe('light-school:edulab:lesson-42');
    expect(issued.attributes).toEqual({ role: 'student' });
    expect(issued.ttlSeconds).toBe(14_400);
  });

  it('hidden participants are forced to receive only (C8), whatever the request says', async () => {
    const t = await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-9',
      name: 'Parent',
      attributes: { role: 'parent' },
      hidden: true,
      permission: TEACHER,
    });
    expect(t.permission).toEqual({
      canPublish: false,
      canPublishSources: [],
      canSubscribe: true,
      canPublishData: false,
    });
    expect(engine.tokens.at(-1)!.hidden).toBe(true);
  });

  it('T4: rejoining keeps the rights the teacher set, not the defaults', async () => {
    const first = await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-7',
      name: 'Lina',
      attributes: {},
      hidden: false,
    });
    engine.connect('light-school:edulab:lesson-42', engine.tokens.at(-1)!);
    expect(first.permission).toEqual(LOCKED);

    await rooms.updateParticipant(edulab, 'lesson-42', 'user-7', { permission: MIC });
    const again = await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-7',
      name: 'Lina',
      attributes: {},
      hidden: false,
    });
    expect(again.permission).toEqual(MIC);

    await rooms.updateParticipant(edulab, 'lesson-42', 'user-7', { permission: LOCKED });
    const third = await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-7',
      name: 'Lina',
      attributes: {},
      hidden: false,
    });
    expect(third.permission).toEqual(LOCKED);
  });

  it('refuses a token when the room is full, but not for someone already inside', async () => {
    for (const id of ['a', 'b', 'c']) {
      await rooms.createToken(edulab, 'lesson-42', { identity: id, name: id, attributes: {}, hidden: false });
      engine.connect('light-school:edulab:lesson-42', engine.tokens.at(-1)!);
    }
    expect(
      await code(rooms.createToken(edulab, 'lesson-42', { identity: 'd', name: 'd', attributes: {}, hidden: false })),
    ).toBe('limit_reached');
    expect(
      await code(rooms.createToken(edulab, 'lesson-42', { identity: 'b', name: 'b', attributes: {}, hidden: false })),
    ).toBe('ok');
  });

  it('refuses a token after the room time limit', async () => {
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect(
      await code(
        rooms.createToken(edulab, 'lesson-42', { identity: 'late', name: 'late', attributes: {}, hidden: false }),
      ),
    ).toBe('limit_reached');
  });

  it('refuses a token for a room that does not exist', async () => {
    expect(
      await code(rooms.createToken(edulab, 'nope', { identity: 'x', name: 'x', attributes: {}, hidden: false })),
    ).toBe('room_not_found');
  });
});

describe('S3/S4/S5 participants and data', () => {
  beforeEach(async () => {
    await rooms.createRoom(edulab, { name: 'lesson-42' });
    await rooms.createToken(edulab, 'lesson-42', {
      identity: 'user-7',
      name: 'Lina',
      attributes: { role: 'student', hand: 'raised' },
      hidden: false,
    });
    engine.connect('light-school:edulab:lesson-42', engine.tokens.at(-1)!);
  });

  it('S3 lists participants', async () => {
    const list = await rooms.listParticipants(edulab, 'lesson-42');
    expect(list.map((p) => p.identity)).toEqual(['user-7']);
  });

  it('S4 replaces the whole permission set and clears an attribute', async () => {
    const p = await rooms.updateParticipant(edulab, 'lesson-42', 'user-7', {
      permission: MIC,
      attributes: { hand: '' },
    });
    expect(p.permission).toEqual(MIC);
    expect(p.attributes).toEqual({ role: 'student' });
  });

  it('S4 on someone not in the room is participant_not_found', async () => {
    expect(await code(rooms.updateParticipant(edulab, 'lesson-42', 'ghost', { permission: MIC }))).toBe(
      'participant_not_found',
    );
  });

  it('S5 sends data on a topic, to everyone or to some', async () => {
    await rooms.sendData(edulab, 'lesson-42', { topic: 'chat', payload: '{"text":"hi"}' });
    await rooms.sendData(edulab, 'lesson-42', {
      topic: 'chat_state',
      payload: 'locked',
      destinationIdentities: ['user-7'],
    });
    expect(engine.sentData).toEqual([
      { room: 'light-school:edulab:lesson-42', topic: 'chat', payload: '{"text":"hi"}', to: undefined },
      { room: 'light-school:edulab:lesson-42', topic: 'chat_state', payload: 'locked', to: ['user-7'] },
    ]);
  });

  it('S5 refuses a payload over 15 KB', async () => {
    expect(await code(rooms.sendData(edulab, 'lesson-42', { topic: 'chat', payload: 'x'.repeat(15_001) }))).toBe(
      'payload_too_large',
    );
  });
});

describe('room sweeper', () => {
  it('closes rooms past max_room_minutes and leaves the rest', async () => {
    await rooms.createRoom(edulab, { name: 'old' });
    clock = new Date(clock.getTime() + 30 * 60_000);
    await rooms.createRoom(edulab, { name: 'new' });
    clock = new Date(clock.getTime() + 31 * 60_000); // old: 61 min, new: 31 min
    const swept: string[] = [];
    const sweeper = new RoomSweeper(
      engine,
      new MemoryTenantStore(tenants),
      memoryLogger().logger,
      (t) => swept.push(t),
      () => clock,
    );
    expect(await sweeper.sweep()).toBe(1);
    expect([...engine.rooms.keys()]).toEqual(['light-school:edulab:new']);
    expect(swept).toEqual(['light-school']);
  });
});
