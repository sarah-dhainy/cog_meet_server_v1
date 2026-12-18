import { z } from 'zod';
import { SOURCES, type EngineParticipant, type Permission } from '../media/media.engine.js';
import { ROOM_NAME } from '../rooms/room-names.js';
import type { IssuedToken, RoomView } from '../rooms/rooms.types.js';

// Request validation and response shaping. JSON is snake_case, times ISO 8601 UTC.

export const roomParam = z.object({ room: z.string().regex(ROOM_NAME, 'letters, digits, _ or -, at most 64') });

const IDENTITY = /^[A-Za-z0-9_.@:-]{1,128}$/;
export const participantParam = roomParam.extend({
  identity: z.string().regex(IDENTITY, 'letters, digits and _ . @ : -, at most 128'),
});

const attributes = z
  .record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'snake_case key'), z.string().max(512))
  .refine((a) => Object.keys(a).length <= 20, 'at most 20 attributes');

const permission = z
  .object({
    can_publish: z.boolean(),
    can_publish_sources: z.array(z.enum(SOURCES)).max(SOURCES.length).default([]),
    can_subscribe: z.boolean(),
    can_publish_data: z.boolean(),
  })
  .strict()
  .superRefine((p, ctx) => {
    // In LiveKit an empty source list means "every source", so publishing
    // must name its sources explicitly.
    if (p.can_publish && p.can_publish_sources.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['can_publish_sources'],
        message: 'name at least one source when can_publish is true',
      });
    }
  })
  .transform((p): Permission => ({
    canPublish: p.can_publish,
    canPublishSources: p.can_publish ? [...new Set(p.can_publish_sources)] : [],
    canSubscribe: p.can_subscribe,
    canPublishData: p.can_publish_data,
  }));

export const createRoomBody = z
  .object({
    name: z.string().regex(ROOM_NAME, 'letters, digits, _ or -, at most 64'),
    empty_timeout: z.number().int().min(10).max(86_400).optional(),
    max_participants: z.number().int().min(1).max(1000).optional(),
  })
  .strict();

export const createTokenBody = z
  .object({
    identity: z.string().regex(IDENTITY, 'letters, digits and _ . @ : -, at most 128'),
    name: z.string().min(1).max(128).optional(),
    role: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,31}$/, 'lowercase word, e.g. teacher')
      .optional(),
    attributes: attributes.optional(),
    hidden: z.boolean().default(false),
    permission: permission.optional(),
  })
  .strict();

export const updateParticipantBody = z
  .object({ permission: permission.optional(), attributes: attributes.optional() })
  .strict()
  .refine((b) => b.permission !== undefined || b.attributes !== undefined, 'send permission, attributes or both');

export const sendDataBody = z
  .object({
    topic: z.string().regex(/^[a-z0-9_.-]{1,64}$/, 'lowercase letters, digits, _ . -'),
    payload: z.union([z.string().min(1), z.record(z.string(), z.unknown()), z.array(z.unknown())]),
    destination_identities: z.array(z.string().regex(IDENTITY)).min(1).max(100).optional(),
  })
  .strict();

const iso = (d: Date | undefined): string | null => (d ? d.toISOString() : null);

export function permissionJson(p: Permission) {
  return {
    can_publish: p.canPublish,
    can_publish_sources: p.canPublishSources,
    can_subscribe: p.canSubscribe,
    can_publish_data: p.canPublishData,
  };
}

export function roomJson(r: RoomView) {
  return {
    name: r.name,
    created_at: r.createdAt.toISOString(),
    empty_timeout: r.emptyTimeoutSeconds,
    max_participants: r.maxParticipants,
    num_participants: r.numParticipants,
  };
}

export function participantJson(p: EngineParticipant) {
  return {
    identity: p.identity,
    name: p.name,
    state: p.state,
    joined_at: iso(p.joinedAt),
    hidden: p.hidden,
    permission: permissionJson(p.permission),
    attributes: p.attributes,
    tracks: p.tracks.map((t) => ({ sid: t.sid, source: t.source, kind: t.kind, muted: t.muted })),
  };
}

export function tokenJson(t: IssuedToken) {
  return {
    token: t.token,
    url: t.url,
    room: t.room,
    identity: t.identity,
    expires_at: t.expiresAt.toISOString(),
    hidden: t.hidden,
    permission: permissionJson(t.permission),
  };
}
