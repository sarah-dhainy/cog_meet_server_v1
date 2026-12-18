import type { Permission } from '../media/media.engine.js';

/**
 * Each participant's current rights, per room (T4): a participant who rejoins
 * with a new token gets the rights they had, not the defaults, so a revoked
 * microphone stays revoked. In-memory for the pilot; Redis later.
 */
export interface RightsStore {
  get(room: string, identity: string): Permission | undefined;
  set(room: string, identity: string, permission: Permission): void;
  deleteRoom(room: string): void;
}
