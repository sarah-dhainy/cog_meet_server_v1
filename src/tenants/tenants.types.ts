// Tenants & keys (architecture box "Tenants & keys"). For the pilot they come
// from a file (COGMEET_TENANTS_FILE); later from Postgres behind the same store.

export interface ProjectKey {
  /** Public id, sent as the JWT `iss` claim. */
  id: string;
  /** HS256 secret, at least 32 characters. Never logged, never sent. */
  secret: string;
}

export interface Project {
  slug: string;
  name: string;
  /** Where signed webhooks go (W1–W3). Optional: no URL, no webhooks. */
  webhookUrl?: string | undefined;
  keys: ProjectKey[];
}

export interface Plan {
  maxParticipantsPerRoom: number;
  maxRoomMinutes: number;
}

export interface Tenant {
  slug: string;
  name: string;
  plan: Plan;
  projects: Project[];
}

/** Who is calling, resolved from a key id. */
export interface Caller {
  tenant: Tenant;
  project: Project;
  keyId: string;
}
