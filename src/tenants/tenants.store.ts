import type { Caller, ProjectKey, Project, Tenant } from './tenants.types.js';

export interface TenantStore {
  /** The tenant, project and key behind a key id, or undefined. */
  findByKeyId(keyId: string): (Caller & { key: ProjectKey }) | undefined;
  findProject(tenantSlug: string, projectSlug: string): { tenant: Tenant; project: Project } | undefined;
  list(): Tenant[];
}
