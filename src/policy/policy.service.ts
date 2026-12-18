// Plans, limits & settings (architecture box "Plans & limits"). For the pilot
// the policy checks only room size and duration (conventions §6). Pure
// functions: no I/O, easy to test.

import { DomainError } from '../errors.js';
import type { Plan } from '../tenants/tenants.types.js';

/** The room size to create: the requested size, never above the plan. */
export function roomSize(requested: number | undefined, plan: Plan): number {
  if (requested !== undefined && requested > plan.maxParticipantsPerRoom) {
    throw new DomainError('limit_reached', {
      limit: 'max_participants_per_room',
      allowed: plan.maxParticipantsPerRoom,
      requested,
    });
  }
  return requested ?? plan.maxParticipantsPerRoom;
}

/** Minutes a room has been open. */
export function roomAgeMinutes(createdAt: Date, now: Date): number {
  return (now.getTime() - createdAt.getTime()) / 60_000;
}

/**
 * May one more person get a token for this room?
 * Someone already in the room (rejoining, or a second device) never counts as extra.
 */
export function checkJoin(input: {
  plan: Plan;
  roomMaxParticipants: number;
  roomCreatedAt: Date;
  participantsInRoom: number;
  alreadyInRoom: boolean;
  now: Date;
}): void {
  const cap = Math.min(
    input.roomMaxParticipants || input.plan.maxParticipantsPerRoom,
    input.plan.maxParticipantsPerRoom,
  );
  if (!input.alreadyInRoom && input.participantsInRoom >= cap) {
    throw new DomainError('limit_reached', { limit: 'max_participants_per_room', allowed: cap });
  }
  if (roomAgeMinutes(input.roomCreatedAt, input.now) >= input.plan.maxRoomMinutes) {
    throw new DomainError('limit_reached', { limit: 'max_room_minutes', allowed: input.plan.maxRoomMinutes });
  }
}

/** Has the room passed its plan's time limit? (used by the room sweeper) */
export function isOverTime(createdAt: Date, plan: Plan, now: Date): boolean {
  return roomAgeMinutes(createdAt, now) >= plan.maxRoomMinutes;
}
