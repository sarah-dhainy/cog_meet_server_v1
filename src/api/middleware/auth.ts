import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DomainError } from '../../errors.js';
import type { TenantsService } from '../../tenants/tenants.service.js';
import type { Caller } from '../../tenants/tenants.types.js';
import type { RateLimiter } from './rate-limit.js';

declare module 'fastify' {
  interface FastifyRequest {
    caller?: Caller;
  }
}

/** S6: every /v1 route needs a valid project-signed JWT. There is no other way in. */
export function requireProjectAuth(app: FastifyInstance, tenants: TenantsService, limiter: RateLimiter): void {
  app.addHook('onRequest', async (request) => {
    const caller = await tenants.authenticate(request.headers.authorization);
    request.caller = caller;
    const retryAfter = limiter.hit(caller.keyId);
    if (retryAfter > 0) throw new DomainError('rate_limited', { retry_after: retryAfter });
  });
}

export function callerOf(request: FastifyRequest): Caller {
  if (!request.caller) throw new DomainError('unauthorized');
  return request.caller;
}
