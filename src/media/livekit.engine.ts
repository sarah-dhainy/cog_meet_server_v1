import {
  AccessToken,
  DataPacket_Kind,
  ParticipantInfo_State,
  RoomServiceClient,
  ServerError,
  TrackSource,
  TrackType,
  WebhookReceiver,
  type ParticipantInfo,
  type Room,
} from 'livekit-server-sdk';
import {
  EngineAuthError,
  type CreateRoomInput,
  type EngineEvent,
  type EngineParticipant,
  type EngineRoom,
  type JoinTokenInput,
  type MediaEngine,
  type Permission,
  type Source,
} from './media.engine.js';

const TO_TRACK_SOURCE: Record<Source, TrackSource> = {
  microphone: TrackSource.MICROPHONE,
  camera: TrackSource.CAMERA,
  screen_share: TrackSource.SCREEN_SHARE,
  screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO,
};

function fromTrackSource(s: TrackSource): Source | 'unknown' {
  switch (s) {
    case TrackSource.MICROPHONE:
      return 'microphone';
    case TrackSource.CAMERA:
      return 'camera';
    case TrackSource.SCREEN_SHARE:
      return 'screen_share';
    case TrackSource.SCREEN_SHARE_AUDIO:
      return 'screen_share_audio';
    default:
      return 'unknown';
  }
}

const STATES: Record<ParticipantInfo_State, EngineParticipant['state']> = {
  [ParticipantInfo_State.JOINING]: 'joining',
  [ParticipantInfo_State.JOINED]: 'joined',
  [ParticipantInfo_State.ACTIVE]: 'active',
  [ParticipantInfo_State.DISCONNECTED]: 'disconnected',
};

const FORWARDED_EVENTS = new Set<EngineEvent['type']>([
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
]);

// LiveKit's DisconnectReason values, as snake_case names for webhooks and logs.
const DISCONNECT_REASONS = [
  'unknown',
  'client_initiated',
  'duplicate_identity',
  'server_shutdown',
  'participant_removed',
  'room_deleted',
  'state_mismatch',
  'join_failure',
  'migration',
  'signal_close',
  'room_closed',
  'user_unavailable',
  'user_rejected',
  'sip_trunk_failure',
  'connection_timeout',
  'media_failure',
  'agent_error',
] as const;
const disconnectReason = (n: number): string | undefined => (n ? (DISCONNECT_REASONS[n] ?? `reason_${n}`) : undefined);

/** LiveKit adds its own `lk.*` attributes (e.g. lk.rtc.joinRequestTime); apps never see them. */
const appAttributes = (a: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(a).filter(([k]) => !k.startsWith('lk.')));

const secondsToDate = (s: bigint | number | undefined): Date | undefined =>
  s === undefined || BigInt(s) === 0n ? undefined : new Date(Number(s) * 1000);

function toRoom(r: Room): EngineRoom {
  return {
    name: r.name,
    createdAt: secondsToDate(r.creationTime) ?? new Date(),
    emptyTimeoutSeconds: r.emptyTimeout,
    maxParticipants: r.maxParticipants,
    numParticipants: r.numParticipants,
  };
}

function toPermission(p: ParticipantInfo['permission']): Permission {
  const sources = (p?.canPublishSources ?? []).map(fromTrackSource).filter((s): s is Source => s !== 'unknown');
  const canPublish = p?.canPublish ?? false;
  return {
    canPublish,
    canPublishSources: canPublish ? sources : [],
    canSubscribe: p?.canSubscribe ?? false,
    canPublishData: p?.canPublishData ?? false,
  };
}

function toParticipant(p: ParticipantInfo): EngineParticipant {
  return {
    identity: p.identity,
    name: p.name,
    state: STATES[p.state] ?? 'disconnected',
    joinedAt: secondsToDate(p.joinedAt),
    hidden: p.permission?.hidden ?? false,
    permission: toPermission(p.permission),
    attributes: appAttributes(p.attributes),
    tracks: p.tracks.map((t) => ({
      sid: t.sid,
      source: fromTrackSource(t.source),
      kind:
        t.type === TrackType.AUDIO
          ? 'audio'
          : t.type === TrackType.VIDEO
            ? 'video'
            : t.type === TrackType.DATA
              ? 'data'
              : 'unknown',
      muted: t.muted,
    })),
  };
}

const isNotFound = (err: unknown): boolean =>
  err instanceof ServerError && (err.status === 404 || err.code === 'not_found');

export class LiveKitEngine implements MediaEngine {
  private readonly rooms: RoomServiceClient;
  private readonly webhooks: WebhookReceiver;

  constructor(
    url: string,
    private readonly apiKey: string,
    private readonly apiSecret: string,
  ) {
    this.rooms = new RoomServiceClient(url, apiKey, apiSecret);
    this.webhooks = new WebhookReceiver(apiKey, apiSecret);
  }

  async createRoom(input: CreateRoomInput): Promise<EngineRoom> {
    const room = await this.rooms.createRoom({
      name: input.name,
      emptyTimeout: input.emptyTimeoutSeconds,
      departureTimeout: input.departureTimeoutSeconds,
      maxParticipants: input.maxParticipants,
    });
    return toRoom(room);
  }

  async getRoom(name: string): Promise<EngineRoom | undefined> {
    const [room] = await this.rooms.listRooms([name]);
    return room ? toRoom(room) : undefined;
  }

  async listRooms(): Promise<EngineRoom[]> {
    return (await this.rooms.listRooms()).map(toRoom);
  }

  async deleteRoom(name: string): Promise<boolean> {
    if (!(await this.getRoom(name))) return false;
    try {
      await this.rooms.deleteRoom(name);
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async listParticipants(room: string): Promise<EngineParticipant[]> {
    return (await this.rooms.listParticipants(room)).map(toParticipant);
  }

  async updateParticipant(
    room: string,
    identity: string,
    update: { permission?: Permission; attributes?: Record<string, string> },
  ): Promise<EngineParticipant | undefined> {
    let current: ParticipantInfo;
    try {
      current = await this.rooms.getParticipant(room, identity);
    } catch (err) {
      if (isNotFound(err)) return undefined;
      throw err;
    }
    try {
      const updated = await this.rooms.updateParticipant(room, identity, {
        ...(update.attributes ? { attributes: update.attributes } : {}),
        ...(update.permission
          ? {
              // LiveKit replaces the whole permission message, so keep the
              // fields we don't manage (hidden, recorder, agent…) as they are.
              permission: {
                ...current.permission,
                canPublish: update.permission.canPublish,
                canPublishSources: update.permission.canPublishSources.map((s) => TO_TRACK_SOURCE[s]),
                canSubscribe: update.permission.canSubscribe,
                canPublishData: update.permission.canPublishData,
                hidden: current.permission?.hidden ?? false,
              },
            }
          : {}),
      });
      return toParticipant(updated);
    } catch (err) {
      if (isNotFound(err)) return undefined;
      throw err;
    }
  }

  async sendData(
    room: string,
    payload: Uint8Array,
    options: { topic: string; destinationIdentities?: string[] },
  ): Promise<void> {
    await this.rooms.sendData(room, payload, DataPacket_Kind.RELIABLE, {
      topic: options.topic,
      ...(options.destinationIdentities?.length ? { destinationIdentities: options.destinationIdentities } : {}),
    });
  }

  async createJoinToken(input: JoinTokenInput): Promise<string> {
    const at = new AccessToken(this.apiKey, this.apiSecret, {
      identity: input.identity,
      name: input.name,
      ttl: input.ttlSeconds,
      attributes: input.attributes,
    });
    at.addGrant({
      roomJoin: true,
      room: input.room,
      canSubscribe: input.permission.canSubscribe,
      canPublish: input.permission.canPublish,
      canPublishSources: input.permission.canPublishSources.map((s) => TO_TRACK_SOURCE[s]),
      canPublishData: input.permission.canPublishData,
      canUpdateOwnMetadata: false,
      hidden: input.hidden,
    });
    return at.toJwt();
  }

  async verifyWebhook(body: string, authorization: string | undefined): Promise<EngineEvent | undefined> {
    let event;
    try {
      event = await this.webhooks.receive(body, authorization);
    } catch (err) {
      throw new EngineAuthError((err as Error).message);
    }
    const type = event.event as EngineEvent['type'];
    if (!FORWARDED_EVENTS.has(type) || !event.room) return undefined;
    const p = event.participant;
    return {
      id: event.id,
      type,
      createdAt: secondsToDate(event.createdAt) ?? new Date(),
      room: {
        name: event.room.name,
        createdAt: secondsToDate(event.room.creationTime),
        numParticipants: event.room.numParticipants,
      },
      ...(p
        ? {
            participant: {
              identity: p.identity,
              name: p.name,
              joinedAt: secondsToDate(p.joinedAt),
              attributes: appAttributes(p.attributes),
              disconnectReason: disconnectReason(p.disconnectReason),
            },
          }
        : {}),
    };
  }
}
