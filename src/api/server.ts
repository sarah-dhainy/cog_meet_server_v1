import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { DomainError, type ErrorCode } from '../errors.js';
import type { EventBus } from '../events/events.bus.js';
import type { MediaEngine } from '../media/media.engine.js';
import type { Metrics } from '../observability/metrics.js';
import { traceIdFrom } from '../observability/trace.js';
import type { RoomsService } from '../rooms/rooms.service.js';
import type { TenantsService } from '../tenants/tenants.service.js';
import type { WebhooksService } from '../webhooks/webhooks.service.js';
import { engineWebhookRoute } from './internal.routes.js';
import { requireProjectAuth } from './middleware/auth.js';
import { RateLimiter } from './middleware/rate-limit.js';
import { fail, ok } from './response.js';
import { roomsRoutes } from './v1/rooms.routes.js';

// conventions §9: the status for each error code.
const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  room_not_found: 404,
  participant_not_found: 404,
  limit_reached: 409,
  payload_too_large: 413,
  validation_failed: 422,
  rate_limited: 429,
};

export interface ApiDeps {
  logger: Logger;
  tenants: TenantsService;
  rooms: RoomsService;
  webhooks: WebhooksService;
  engine: MediaEngine;
  bus: EventBus;
  metrics?: Metrics | undefined;
  rateLimitPerMinute?: number;
}

function zodErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || 'body';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

export async function buildApi(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({
    // pino's Logger is a FastifyBaseLogger; the cast keeps Fastify's default generics.
    loggerInstance: deps.logger as unknown as FastifyBaseLogger,
    // We write our own http.request.completed line (below), so Fastify's is off.
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: 'trace_id' }),
    genReqId: (req) => traceIdFrom(req.headers['x-trace-id']),
    bodyLimit: 64 * 1024,
    trustProxy: true,
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-trace-id', request.id);
  });

  // One `http.request.completed` line per request (conventions §11).
  app.addHook('onResponse', async (request, reply) => {
    const status = reply.statusCode;
    const route = request.routeOptions.url ?? 'unmatched';
    const durationMs = Math.round(reply.elapsedTime * 100) / 100;
    deps.metrics?.httpRequests.inc({ method: request.method, route, status: String(status) });
    deps.metrics?.httpDuration.observe({ method: request.method, route }, durationMs / 1000);
    const caller = request.caller;
    const params = (request.params ?? {}) as Record<string, string | undefined>;
    const fields = {
      event: 'http.request.completed',
      tenant: caller?.tenant.slug,
      project: caller?.project.slug,
      room: params.room,
      participant: params.identity,
      method: request.method,
      path: route,
      status,
      duration_ms: durationMs,
    };
    if (status >= 500) request.log.error(fields, 'request completed');
    else if (status >= 400) request.log.warn(fields, 'request completed');
    else request.log.info(fields, 'request completed');
  });

  app.setErrorHandler(async (err, request, reply) => {
    if (err instanceof DomainError) {
      if (err.code === 'rate_limited' && typeof err.details.retry_after === 'number') {
        reply.header('retry-after', String(err.details.retry_after));
      }
      return reply.code(STATUS[err.code]).send(fail(err.code, err.details));
    }
    if (err instanceof ZodError) {
      return reply.code(422).send(fail('validation_failed', zodErrors(err)));
    }
    const e = err as Error & { statusCode?: number; code?: string };
    if (e.statusCode === 413 || e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send(fail('payload_too_large'));
    }
    if (e.statusCode === 415 || e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send(fail('unsupported_media_type'));
    }
    if (e.statusCode === 400) {
      return reply.code(422).send(fail('validation_failed', { body: [e.message] }));
    }
    // Never swallow an error (conventions §11).
    request.log.error(
      { event: 'exception.server_error', err, path: request.routeOptions.url, method: request.method },
      e.message,
    );
    return reply.code(500).send(fail('server_error'));
  });

  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send(fail('not_found')));

  app.get('/health', async () => ok('ok', { status: 'up' }));

  engineWebhookRoute(app, deps.engine, deps.bus, (type) => deps.metrics?.engineEvents.inc({ event: type }));

  const limiter = new RateLimiter(deps.rateLimitPerMinute ?? 600);
  await app.register(
    async (v1) => {
      requireProjectAuth(v1, deps.tenants, limiter);
      roomsRoutes(v1, deps.rooms, deps.webhooks);
    },
    { prefix: '/v1' },
  );

  return app;
}

/** Private metrics endpoint on its own port (never public). */
export async function buildMetricsServer(metrics: Metrics, logger: Logger): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.get('/internal/metrics', async (_request, reply) => {
    reply.header('content-type', metrics.registry.contentType);
    return metrics.registry.metrics();
  });
  return app;
}
