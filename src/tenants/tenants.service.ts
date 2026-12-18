import { decodeJwt, jwtVerify, errors as joseErrors } from 'jose';
import { DomainError } from '../errors.js';
import type { TenantStore } from './tenants.store.js';
import type { Caller } from './tenants.types.js';

/** Longest a request JWT may live (S6). Backends sign a fresh one per call. */
const MAX_REQUEST_TOKEN_SECONDS = 10 * 60;

export class TenantsService {
  constructor(private readonly store: TenantStore) {}

  /**
   * S6: a project backend signs a short-lived HS256 JWT with its secret and
   * sends `Authorization: Bearer <jwt>`. `iss` is the key id. The secret never travels.
   */
  async authenticate(authorization: string | undefined): Promise<Caller> {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined;
    if (!token) throw new DomainError('unauthorized', { reason: 'missing_bearer_token' });

    let keyId: string | undefined;
    try {
      keyId = decodeJwt(token).iss;
    } catch {
      throw new DomainError('unauthorized', { reason: 'malformed_token' });
    }
    const match = keyId ? this.store.findByKeyId(keyId) : undefined;
    if (!match) throw new DomainError('unauthorized', { reason: 'unknown_key' });

    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(match.key.secret), {
        algorithms: ['HS256'],
        issuer: match.keyId,
        requiredClaims: ['exp', 'iat'],
        maxTokenAge: `${MAX_REQUEST_TOKEN_SECONDS}s`,
        clockTolerance: 30,
      });
      if (
        typeof payload.exp === 'number' &&
        typeof payload.iat === 'number' &&
        payload.exp - payload.iat > MAX_REQUEST_TOKEN_SECONDS
      ) {
        throw new DomainError('unauthorized', { reason: 'token_lifetime_too_long' });
      }
    } catch (err) {
      if (err instanceof DomainError) throw err;
      const reason = err instanceof joseErrors.JWTExpired ? 'token_expired' : 'bad_signature_or_claims';
      throw new DomainError('unauthorized', { reason });
    }
    return { tenant: match.tenant, project: match.project, keyId: match.keyId };
  }
}
