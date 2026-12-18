import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { SECRET_A, testTenants } from '../../tests/helpers.js';
import { DomainError } from '../errors.js';
import { MemoryTenantStore } from '../store/memory/tenants.memory.js';
import { parseTenants } from './tenants.file.js';
import { signRequestToken } from './request-token.js';
import { TenantsService } from './tenants.service.js';

const service = new TenantsService(new MemoryTenantStore(testTenants()));

async function reason(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
    return 'accepted';
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('unauthorized');
    return (err as DomainError).details.reason;
  }
}

describe('tenants file', () => {
  const file = {
    tenants: [
      {
        slug: 'light-school',
        name: 'Light School',
        plan: { max_participants_per_room: 100, max_room_minutes: 240 },
        projects: [{ slug: 'edulab', name: 'EduLab', keys: [{ id: 'edulab-key', secret: SECRET_A }] }],
      },
    ],
  };

  it('parses into camelCase tenants', () => {
    const [t] = parseTenants(file);
    expect(t?.plan).toEqual({ maxParticipantsPerRoom: 100, maxRoomMinutes: 240 });
    expect(t?.projects[0]?.keys[0]?.id).toBe('edulab-key');
  });

  it('rejects short secrets and bad slugs, naming the path', () => {
    const bad = structuredClone(file);
    bad.tenants[0]!.slug = 'Light School';
    bad.tenants[0]!.projects[0]!.keys[0]!.secret = 'short';
    expect(() => parseTenants(bad)).toThrow(/tenants\.0\.slug[\s\S]*secret: at least 32/);
  });

  it('rejects a key id used twice', () => {
    const dup = structuredClone(file);
    dup.tenants[0]!.projects.push({ slug: 'second', name: 'Second', keys: [{ id: 'edulab-key', secret: SECRET_A }] });
    expect(() => parseTenants(dup)).toThrow(/key id "edulab-key" is used twice/);
  });
});

describe('S6 request authentication', () => {
  it('accepts a fresh token signed with the project secret', async () => {
    const caller = await service.authenticate(`Bearer ${await signRequestToken('edulab-key', SECRET_A)}`);
    expect(caller.tenant.slug).toBe('light-school');
    expect(caller.project.slug).toBe('edulab');
  });

  it('refuses a missing header, an unknown key, a wrong secret and garbage', async () => {
    expect(await reason(service.authenticate(undefined))).toBe('missing_bearer_token');
    expect(await reason(service.authenticate('Bearer not-a-jwt'))).toBe('malformed_token');
    expect(await reason(service.authenticate(`Bearer ${await signRequestToken('nobody', SECRET_A)}`))).toBe(
      'unknown_key',
    );
    expect(await reason(service.authenticate(`Bearer ${await signRequestToken('edulab-key', 'x'.repeat(40))}`))).toBe(
      'bad_signature_or_claims',
    );
  });

  it('refuses an expired token and one that lives too long', async () => {
    const key = new TextEncoder().encode(SECRET_A);
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('edulab-key')
      .setIssuedAt(now - 600)
      .setExpirationTime(now - 300)
      .sign(key);
    expect(await reason(service.authenticate(`Bearer ${expired}`))).toBe('token_expired');
    const long = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('edulab-key')
      .setIssuedAt()
      .setExpirationTime('2h')
      .sign(key);
    expect(await reason(service.authenticate(`Bearer ${long}`))).toBe('token_lifetime_too_long');
  });

  it('refuses a token with no expiry', async () => {
    const key = new TextEncoder().encode(SECRET_A);
    const noExp = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('edulab-key')
      .setIssuedAt()
      .sign(key);
    expect(await reason(service.authenticate(`Bearer ${noExp}`))).toBe('bad_signature_or_claims');
  });
});
