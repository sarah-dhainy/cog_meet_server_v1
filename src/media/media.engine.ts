// Media nodes (architecture box "Media nodes (SFU)"). The SFU is a self-hosted
// LiveKit server (decision D10, proposed). Everything above this interface is
// ours; only livekit.engine.ts knows LiveKit's API, so the engine can be
// swapped without touching services or handlers.

export const SOURCES = ['microphone', 'camera', 'screen_share', 'screen_share_audio'] as const;
export type Source = (typeof SOURCES)[number];

/** What a participant may do. S4 replaces the whole set at once. */
export interface Permission {
  canPublish: boolean;
  /** Which sources may be published. Empty when canPublish is false. */
  canPublishSources: Source[];
  canSubscribe: boolean;
  canPublishData: boolean;
}

export interface EngineRoom {
  /** The engine-side name: `<tenant>:<project>:<room>` (see rooms/room-names.ts). */
  name: string;
  createdAt: Date;
  emptyTimeoutSeconds: number;
  maxParticipants: number;
  numParticipants: number;
}

export type ParticipantState = 'joining' | 'joined' | 'active' | 'disconnected';

export interface EngineTrack {
  sid: string;
  source: Source | 'unknown';
  kind: 'audio' | 'video' | 'data' | 'unknown';
  muted: boolean;
}

export interface EngineParticipant {
  identity: string;
  name: string;
  state: ParticipantState;
  joinedAt: Date | undefined;
  hidden: boolean;
  permission: Permission;
  attributes: Record<string, string>;
  tracks: EngineTrack[];
}

export interface CreateRoomInput {
  name: string;
  emptyTimeoutSeconds: number;
  departureTimeoutSeconds: number;
  maxParticipants: number;
}

export interface JoinTokenInput {
  room: string;
  identity: string;
  name: string;
  attributes: Record<string, string>;
  permission: Permission;
  hidden: boolean;
  ttlSeconds: number;
}

/** A room or participant event reported by the engine (its webhooks). */
export interface EngineEvent {
  /** Unique id from the engine; the same event delivered twice keeps the same id. */
  id: string;
  type: 'room_started' | 'room_finished' | 'participant_joined' | 'participant_left' | 'participant_connection_aborted';
  createdAt: Date;
  room: { name: string; createdAt: Date | undefined; numParticipants: number };
  participant?: {
    identity: string;
    name: string;
    joinedAt: Date | undefined;
    attributes: Record<string, string>;
    disconnectReason: string | undefined;
  };
}

export interface MediaEngine {
  createRoom(input: CreateRoomInput): Promise<EngineRoom>;
  getRoom(name: string): Promise<EngineRoom | undefined>;
  listRooms(): Promise<EngineRoom[]>;
  /** Disconnects everyone with a "room deleted" reason. False if the room did not exist. */
  deleteRoom(name: string): Promise<boolean>;
  listParticipants(room: string): Promise<EngineParticipant[]>;
  /**
   * Replaces the participant's permission set (and merges attributes). The
   * engine enforces it on the server: a removed source is unpublished and stops
   * being forwarded even if the client ignores the change (S4).
   * Undefined if the participant is not in the room.
   */
  updateParticipant(
    room: string,
    identity: string,
    update: { permission?: Permission; attributes?: Record<string, string> },
  ): Promise<EngineParticipant | undefined>;
  sendData(
    room: string,
    payload: Uint8Array,
    options: { topic: string; destinationIdentities?: string[] },
  ): Promise<void>;
  createJoinToken(input: JoinTokenInput): Promise<string>;
  /** Verifies an engine webhook (signature and body hash). Undefined for events we don't forward. */
  verifyWebhook(body: string, authorization: string | undefined): Promise<EngineEvent | undefined>;
}

export class EngineAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineAuthError';
  }
}
