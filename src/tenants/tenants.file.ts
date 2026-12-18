import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Tenant } from './tenants.types.js';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KEY_ID = /^[A-Za-z0-9_-]{3,64}$/;

const fileSchema = z.object({
  tenants: z
    .array(
      z.object({
        slug: z.string().regex(SLUG, 'lowercase letters, digits and single dashes'),
        name: z.string().min(1),
        plan: z.object({
          max_participants_per_room: z.number().int().min(1).max(1000).default(100),
          max_room_minutes: z.number().int().min(1).max(1440).default(240),
        }),
        projects: z
          .array(
            z.object({
              slug: z.string().regex(SLUG, 'lowercase letters, digits and single dashes'),
              name: z.string().min(1),
              webhook_url: z
                .string()
                .regex(/^https?:\/\/\S+$/)
                .optional(),
              keys: z
                .array(
                  z.object({
                    id: z.string().regex(KEY_ID, '3-64 letters, digits, _ or -'),
                    secret: z.string().min(32, 'at least 32 characters'),
                  }),
                )
                .min(1),
            }),
          )
          .min(1),
      }),
    )
    .min(1),
});

/** Reads and checks the tenants file. Throws with every problem listed, so the server refuses to start. */
export function loadTenantsFile(path: string): Tenant[] {
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`COGMEET_TENANTS_FILE: cannot read ${path}: ${(err as Error).message}`, { cause: err });
  }
  return parseTenants(raw);
}

export function parseTenants(raw: unknown): Tenant[] {
  const result = fileSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`COGMEET_TENANTS_FILE is invalid:\n  ${lines.join('\n  ')}`);
  }
  const problems: string[] = [];
  const keyIds = new Set<string>();
  const tenantSlugs = new Set<string>();
  for (const t of result.data.tenants) {
    if (tenantSlugs.has(t.slug)) problems.push(`tenant slug "${t.slug}" is used twice`);
    tenantSlugs.add(t.slug);
    const projectSlugs = new Set<string>();
    for (const p of t.projects) {
      if (projectSlugs.has(p.slug)) problems.push(`project slug "${t.slug}/${p.slug}" is used twice`);
      projectSlugs.add(p.slug);
      for (const k of p.keys) {
        if (keyIds.has(k.id)) problems.push(`key id "${k.id}" is used twice`);
        keyIds.add(k.id);
      }
    }
  }
  if (problems.length) throw new Error(`COGMEET_TENANTS_FILE is invalid:\n  ${problems.join('\n  ')}`);

  return result.data.tenants.map((t) => ({
    slug: t.slug,
    name: t.name,
    plan: {
      maxParticipantsPerRoom: t.plan.max_participants_per_room,
      maxRoomMinutes: t.plan.max_room_minutes,
    },
    projects: t.projects.map((p) => ({
      slug: p.slug,
      name: p.name,
      webhookUrl: p.webhook_url,
      keys: p.keys.map((k) => ({ id: k.id, secret: k.secret })),
    })),
  }));
}
