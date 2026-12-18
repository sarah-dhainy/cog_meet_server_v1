import {
  EngineAuthError,
  type CreateRoomInput,
  type EngineEvent,
  type EngineParticipant,
  type EngineRoom,
  type JoinTokenInput,
  type MediaEngine,
  type Permission,
} from './media.engine.js';

/**
 * In-memory MediaEngine for unit tests (docs/conventions.md §12). It keeps
 * rooms, participants, sent data and issued tokens so tests can check them.
 * Webhooks: authorization must be "fake-ok" and the body an EngineEvent as JSON.
 */
export class FakeEngine implements MediaEngine {
  readonly rooms = new Map<string, EngineRoom>();
  readonly participants = new Map<string, Map<string, EngineParticipant>>();
  readonly sentData: { room: string; topic: string; payload: string; to: string[] | undefined }[] = [];
  readonly tokens: JoinTokenInput[] = [];
  now = (): Date => new Date();

  async createRoom(input: CreateRoomInput): Promise<EngineRoom> {
    const existing = this.rooms.get(input.name);
    if (existing) return existing;
    const room: EngineRoom = {
      name: input.name,
      createdAt: this.now(),
      emptyTimeoutSeconds: input.emptyTimeoutSeconds,
      maxParticipants: input.maxParticipants,
      numParticipants: 0,
    };
    this.rooms.set(input.name, room);
    this.participants.set(input.name, new Map());
    return room;
  }

  async getRoom(name: string): Promise<EngineRoom | undefined> {
    const room = this.rooms.get(name);
    return room ? { ...room, numParticipants: this.participants.get(name)?.size ?? 0 } : undefined;
  }

  async listRooms(): Promise<EngineRoom[]> {
    return [...this.rooms.keys()].map((n) => ({
      ...this.rooms.get(n)!,
      numParticipants: this.participants.get(n)?.size ?? 0,
    }));
  }

  async deleteRoom(name: string): Promise<boolean> {
    const existed = this.rooms.delete(name);
    this.participants.delete(name);
    return existed;
  }

  async listParticipants(room: string): Promise<EngineParticipant[]> {
    return [...(this.participants.get(room)?.values() ?? [])];
  }

  async updateParticipant(
    room: string,
    identity: string,
    update: { permission?: Permission; attributes?: Record<string, string> },
  ): Promise<EngineParticipant | undefined> {
    const p = this.participants.get(room)?.get(identity);
    if (!p) return undefined;
    if (update.permission) p.permission = structuredClone(update.permission);
    if (update.attributes) {
      // Like LiveKit: merged, and an empty value removes the key.
      const merged = { ...p.attributes, ...update.attributes };
      p.attributes = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== ''));
    }
    return p;
  }

  async sendData(
    room: string,
    payload: Uint8Array,
    options: { topic: string; destinationIdentities?: string[] },
  ): Promise<void> {
    this.sentData.push({
      room,
      topic: options.topic,
      payload: new TextDecoder().decode(payload),
      to: options.destinationIdentities,
    });
  }

  async createJoinToken(input: JoinTokenInput): Promise<string> {
    this.tokens.push(structuredClone(input));
    return `fake-token-${this.tokens.length}`;
  }

  async verifyWebhook(body: string, authorization: string | undefined): Promise<EngineEvent | undefined> {
    if (authorization !== 'fake-ok') throw new EngineAuthError('bad signature');
    const e = JSON.parse(body) as EngineEvent & { createdAt: string };
    return { ...e, createdAt: new Date(e.createdAt) };
  }

  /** Test helper: a participant connects with the rights of a token. */
  connect(room: string, token: JoinTokenInput): EngineParticipant {
    const p: EngineParticipant = {
      identity: token.identity,
      name: token.name,
      state: 'active',
      joinedAt: this.now(),
      hidden: token.hidden,
      permission: structuredClone(token.permission),
      attributes: { ...token.attributes },
      tracks: [],
    };
    this.participants.get(room)?.set(token.identity, p);
    return p;
  }
}
