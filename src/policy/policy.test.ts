import { describe, expect, it } from 'vitest';
import { DomainError } from '../errors.js';
import { checkJoin, isOverTime, roomSize } from './policy.service.js';

const plan = { maxParticipantsPerRoom: 15, maxRoomMinutes: 60 };
const t0 = new Date('2026-12-16T08:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

function limitOf(fn: () => void): unknown {
  try {
    fn();
    return 'ok';
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    return (err as DomainError).details.limit;
  }
}

describe('policy', () => {
  it('room size defaults to the plan and never exceeds it', () => {
    expect(roomSize(undefined, plan)).toBe(15);
    expect(roomSize(10, plan)).toBe(10);
    expect(limitOf(() => roomSize(16, plan))).toBe('max_participants_per_room');
  });

  const base = {
    plan,
    roomMaxParticipants: 3,
    roomCreatedAt: t0,
    participantsInRoom: 2,
    alreadyInRoom: false,
    now: at(5),
  };

  it('lets people in until the room is full', () => {
    expect(limitOf(() => checkJoin(base))).toBe('ok');
    expect(limitOf(() => checkJoin({ ...base, participantsInRoom: 3 }))).toBe('max_participants_per_room');
  });

  it('someone already in the room (rejoin) does not count as extra', () => {
    expect(limitOf(() => checkJoin({ ...base, participantsInRoom: 3, alreadyInRoom: true }))).toBe('ok');
  });

  it('refuses joins once the room reaches its time limit', () => {
    expect(limitOf(() => checkJoin({ ...base, now: at(60) }))).toBe('max_room_minutes');
    expect(isOverTime(t0, plan, at(59))).toBe(false);
    expect(isOverTime(t0, plan, at(60))).toBe(true);
  });
});
