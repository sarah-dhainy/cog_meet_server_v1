import type { Permission } from '../../media/media.engine.js';
import type { RightsStore } from '../../rooms/rooms.store.js';

export class MemoryRightsStore implements RightsStore {
  private readonly rooms = new Map<string, Map<string, Permission>>();

  get(room: string, identity: string): Permission | undefined {
    const p = this.rooms.get(room)?.get(identity);
    return p ? structuredClone(p) : undefined;
  }

  set(room: string, identity: string, permission: Permission): void {
    let byIdentity = this.rooms.get(room);
    if (!byIdentity) {
      byIdentity = new Map();
      this.rooms.set(room, byIdentity);
    }
    byIdentity.set(identity, structuredClone(permission));
  }

  deleteRoom(room: string): void {
    this.rooms.delete(room);
  }
}
