// Rooms & tokens (architecture box "Rooms & tokens"): create and end rooms,
// sign join tokens, change participants' rights, send data. All business rules
// live here; handlers only validate input and shape output.

import { DomainError } from '../errors.js';
import type { EngineRoom, MediaEngine, Permission } from '../media/media.engine.js';
import { checkJoin, roomSize } from '../policy/policy.service.js';
import type { Caller } from '../tenants/tenants.types.js';
import { engineRoomName, parseEngineRoomName } from './room-names.js';
import type { RightsStore } from './rooms.store.js';
import type {
  CreateRoomInput,
  DataMessage,
  IssuedToken,
  ParticipantUpdate,
  ParticipantView,
  RoomView,
  TokenRequest,
} from './rooms.types.js';

/** Students join with microphone, camera and screen locked (pilot test step 1). */
export const LOCKED: Permission = {
  canPublish: false,
  canPublishSources: [],
  canSubscribe: true,
  canPublishData: true,
};

/** Hidden participants only receive (C8). */
const RECEIVE_ONLY: Permission = {
  canPublish: false,
  canPublishSources: [],
  canSubscribe: true,
  canPublishData: false,
};

export const DEFAULT_EMPTY_TIMEOUT_SECONDS = 600;
export const DEPARTURE_TIMEOUT_SECONDS = 20;
/** Reliable data packets above this size are refused (S5). */
export const MAX_DATA_BYTES = 15_000;

export interface RoomsMetrics {
  tokenIssued(tenant: string): void;
  joinRefused(tenant: string, reason: string): void;
}

const noMetrics: RoomsMetrics = { tokenIssued: () => {}, joinRefused: () => {} };

export class RoomsService {
  constructor(
    private readonly engine: MediaEngine,
    private readonly rights: RightsStore,
    private readonly opts: {
      publicUrl: string;
      tokenTtlSeconds: number;
      now?: () => Date;
      metrics?: RoomsMetrics;
    },
  ) {}

  private get now(): Date {
    return (this.opts.now ?? (() => new Date()))();
  }

  private get metrics(): RoomsMetrics {
    return this.opts.metrics ?? noMetrics;
  }

  private name(caller: Caller, room: string): string {
    return engineRoomName(caller.tenant.slug, caller.project.slug, room);
  }

  private view(room: EngineRoom): RoomView {
    return {
      name: parseEngineRoomName(room.name)?.room ?? room.name,
      createdAt: room.createdAt,
      emptyTimeoutSeconds: room.emptyTimeoutSeconds,
      maxParticipants: room.maxParticipants,
      numParticipants: room.numParticipants,
    };
  }

  private async requireRoom(caller: Caller, room: string): Promise<EngineRoom> {
    const found = await this.engine.getRoom(this.name(caller, room));
    if (!found) throw new DomainError('room_not_found', { room });
    return found;
  }

  /** S1: create a room (or return it if it already exists). */
  async createRoom(caller: Caller, input: CreateRoomInput): Promise<RoomView> {
    const maxParticipants = roomSize(input.maxParticipants, caller.tenant.plan);
    const room = await this.engine.createRoom({
      name: this.name(caller, input.name),
      emptyTimeoutSeconds: input.emptyTimeoutSeconds ?? DEFAULT_EMPTY_TIMEOUT_SECONDS,
      departureTimeoutSeconds: DEPARTURE_TIMEOUT_SECONDS,
      maxParticipants,
    });
    return this.view(room);
  }

  async getRoom(caller: Caller, room: string): Promise<RoomView> {
    return this.view(await this.requireRoom(caller, room));
  }

  /** The caller's own rooms only. */
  async listRooms(caller: Caller): Promise<RoomView[]> {
    const prefix = this.name(caller, '');
    return (await this.engine.listRooms()).filter((r) => r.name.startsWith(prefix)).map((r) => this.view(r));
  }

  /** S2: delete a room; everyone is disconnected with a "room deleted" reason. */
  async deleteRoom(caller: Caller, room: string): Promise<void> {
    const name = this.name(caller, room);
    if (!(await this.engine.deleteRoom(name))) throw new DomainError('room_not_found', { room });
    this.rights.deleteRoom(name);
  }

  /** S3: who is in the room now. */
  async listParticipants(caller: Caller, room: string): Promise<ParticipantView[]> {
    await this.requireRoom(caller, room);
    return this.engine.listParticipants(this.name(caller, room));
  }

  /** T1–T4: a short-lived token for one person in one room, with their rights. */
  async createToken(caller: Caller, room: string, req: TokenRequest): Promise<IssuedToken> {
    const found = await this.requireRoom(caller, room);
    const name = found.name;
    const inRoom = (await this.engine.listParticipants(name)).filter((p) => p.state !== 'disconnected');
    try {
      checkJoin({
        plan: caller.tenant.plan,
        roomMaxParticipants: found.maxParticipants,
        roomCreatedAt: found.createdAt,
        participantsInRoom: inRoom.length,
        alreadyInRoom: inRoom.some((p) => p.identity === req.identity),
        now: this.now,
      });
    } catch (err) {
      if (err instanceof DomainError)
        this.metrics.joinRefused(caller.tenant.slug, String(err.details.limit ?? err.code));
      throw err;
    }

    const permission = req.hidden ? RECEIVE_ONLY : (req.permission ?? this.rights.get(name, req.identity) ?? LOCKED);
    this.rights.set(name, req.identity, permission);

    const ttlSeconds = this.opts.tokenTtlSeconds;
    const token = await this.engine.createJoinToken({
      room: name,
      identity: req.identity,
      name: req.name,
      attributes: req.attributes,
      permission,
      hidden: req.hidden,
      ttlSeconds,
    });
    this.metrics.tokenIssued(caller.tenant.slug);
    return {
      token,
      url: this.opts.publicUrl,
      room,
      identity: req.identity,
      expiresAt: new Date(this.now.getTime() + ttlSeconds * 1000),
      permission,
      hidden: req.hidden,
    };
  }

  /**
   * S4: replace a participant's permission set and/or merge attributes. The
   * engine enforces it on the server immediately. The new rights are kept so a
   * rejoin keeps them (T4).
   */
  async updateParticipant(
    caller: Caller,
    room: string,
    identity: string,
    update: ParticipantUpdate,
  ): Promise<ParticipantView> {
    await this.requireRoom(caller, room);
    const name = this.name(caller, room);
    const updated = await this.engine.updateParticipant(name, identity, update);
    if (!updated) throw new DomainError('participant_not_found', { room, identity });
    if (update.permission) this.rights.set(name, identity, update.permission);
    return updated;
  }

  /** S5: send a data message to the room on a named topic (chat, chat_state…). */
  async sendData(caller: Caller, room: string, msg: DataMessage): Promise<{ bytes: number }> {
    await this.requireRoom(caller, room);
    const payload = new TextEncoder().encode(msg.payload);
    if (payload.byteLength > MAX_DATA_BYTES) {
      throw new DomainError('payload_too_large', { max_bytes: MAX_DATA_BYTES, bytes: payload.byteLength });
    }
    await this.engine.sendData(this.name(caller, room), payload, {
      topic: msg.topic,
      ...(msg.destinationIdentities ? { destinationIdentities: msg.destinationIdentities } : {}),
    });
    return { bytes: payload.byteLength };
  }

  /** Forget rights kept for a room that has finished (event from the engine). */
  roomFinished(engineName: string): void {
    this.rights.deleteRoom(engineName);
  }
}
