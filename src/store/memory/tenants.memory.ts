import type { TenantStore } from '../../tenants/tenants.store.js';
import type { Caller, Project, ProjectKey, Tenant } from '../../tenants/tenants.types.js';

export class MemoryTenantStore implements TenantStore {
  private readonly byKey = new Map<string, Caller & { key: ProjectKey }>();

  constructor(private readonly tenants: Tenant[]) {
    for (const tenant of tenants) {
      for (const project of tenant.projects) {
        for (const key of project.keys) {
          this.byKey.set(key.id, { tenant, project, keyId: key.id, key });
        }
      }
    }
  }

  findByKeyId(keyId: string): (Caller & { key: ProjectKey }) | undefined {
    return this.byKey.get(keyId);
  }

  findProject(tenantSlug: string, projectSlug: string): { tenant: Tenant; project: Project } | undefined {
    const tenant = this.tenants.find((t) => t.slug === tenantSlug);
    const project = tenant?.projects.find((p) => p.slug === projectSlug);
    return tenant && project ? { tenant, project } : undefined;
  }

  list(): Tenant[] {
    return this.tenants;
  }
}
