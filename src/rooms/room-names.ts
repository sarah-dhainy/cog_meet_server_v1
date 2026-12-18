// A room's name inside the engine carries its tenant and project, so rooms of
// different tenants and projects can never collide or be reached by another
// project's key: `<tenant>:<project>:<room>`. Apps only ever see `<room>`.

export const ROOM_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function engineRoomName(tenant: string, project: string, room: string): string {
  return `${tenant}:${project}:${room}`;
}

export function parseEngineRoomName(name: string): { tenant: string; project: string; room: string } | undefined {
  const parts = name.split(':');
  if (parts.length !== 3) return undefined;
  const [tenant, project, room] = parts as [string, string, string];
  return ROOM_NAME.test(room) ? { tenant, project, room } : undefined;
}
