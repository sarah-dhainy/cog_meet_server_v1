import type { EngineParticipant, Permission } from '../media/media.engine.js';

export interface RoomView {
  name: string;
  createdAt: Date;
  emptyTimeoutSeconds: number;
  maxParticipants: number;
  numParticipants: number;
}

export interface CreateRoomInput {
  name: string;
  /** Seconds an empty room stays open before it closes itself (S1). edu_lab uses 600. */
  emptyTimeoutSeconds?: number | undefined;
  maxParticipants?: number | undefined;
}

export interface TokenRequest {
  identity: string;
  name: string;
  /** Shown to everyone in the room, e.g. { role: 'teacher' } (T3). */
  attributes: Record<string, string>;
  /** The rights to join with. Omitted: the participant's current rights (T4), or locked. */
  permission?: Permission | undefined;
  /** Receive only, invisible to everyone else (C8, parents watching). */
  hidden: boolean;
}

export interface IssuedToken {
  token: string;
  url: string;
  room: string;
  identity: string;
  expiresAt: Date;
  permission: Permission;
  hidden: boolean;
}

export interface ParticipantUpdate {
  /** Replaces the whole permission set (S4). */
  permission?: Permission | undefined;
  /** Merged; an empty string removes a key (e.g. clear a raised hand). */
  attributes?: Record<string, string> | undefined;
}

export interface DataMessage {
  topic: string;
  payload: string;
  destinationIdentities?: string[] | undefined;
}

export type ParticipantView = EngineParticipant;
