import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { buildApi, buildMetricsServer } from './api/server.js';
import type { Config } from './config/config.js';
import { MemoryEventBus } from './events/events.bus.js';
import type { MediaEngine } from './media/media.engine.js';
import { Metrics } from './observability/metrics.js';
import { RoomsService } from './rooms/rooms.service.js';
import { RoomSweeper } from './rooms/rooms.sweeper.js';
import { MemoryRightsStore } from './store/memory/rights.memory.js';
import { MemoryTenantStore } from './store/memory/tenants.memory.js';
import { TenantsService } from './tenants/tenants.service.js';
import type { Tenant } from './tenants/tenants.types.js';
import { WebhooksService, type WebhookOptions } from './webhooks/webhooks.service.js';

/** Everything wired together. main.ts adds the real engine and starts listening; tests use a fake engine. */
export interface App {
  api: FastifyInstance;
  metricsServer: FastifyInstance;
  sweeper: RoomSweeper;
  webhooks: WebhooksService;
  rooms: RoomsService;
  metrics: Metrics;
}

export async function createApp(opts: {
  config: Pick<
    Config,
    | 'COGMEET_PUBLIC_URL'
    | 'COGMEET_TOKEN_TTL_MINUTES'
    | 'COGMEET_RATE_LIMIT_PER_MINUTE'
    | 'COGMEET_WEBHOOK_MAX_ATTEMPTS'
  >;
  tenants: Tenant[];
  engine: MediaEngine;
  logger: Logger;
  webhookOptions?: WebhookOptions;
  now?: () => Date;
}): Promise<App> {
  const { config, engine, logger } = opts;
  const metrics = new Metrics(engine);
  const tenantStore = new MemoryTenantStore(opts.tenants);
  const tenants = new TenantsService(tenantStore);
  const rooms = new RoomsService(engine, new MemoryRightsStore(), {
    publicUrl: config.COGMEET_PUBLIC_URL,
    tokenTtlSeconds: config.COGMEET_TOKEN_TTL_MINUTES * 60,
    ...(opts.now ? { now: opts.now } : {}),
    metrics: {
      tokenIssued: (tenant) => metrics.tokensIssued.inc({ tenant }),
      joinRefused: (tenant, reason) => metrics.joinsRefused.inc({ tenant, reason }),
    },
  });
  const webhooks = new WebhooksService(tenantStore, logger, {
    maxAttempts: config.COGMEET_WEBHOOK_MAX_ATTEMPTS,
    metrics: { delivery: (tenant, result) => metrics.webhookDeliveries.inc({ tenant, result }) },
    ...opts.webhookOptions,
  });

  const bus = new MemoryEventBus(logger);
  bus.subscribe('webhooks', (event, traceId) => webhooks.handle(event, traceId));
  bus.subscribe('rights-cleanup', (event) => {
    if (event.type === 'room_finished') rooms.roomFinished(event.room.name);
  });

  const sweeper = new RoomSweeper(
    engine,
    tenantStore,
    logger,
    (tenant) => metrics.roomsSwept.inc({ tenant }),
    opts.now,
  );
  const api = await buildApi({
    logger,
    tenants,
    rooms,
    webhooks,
    engine,
    bus,
    metrics,
    rateLimitPerMinute: config.COGMEET_RATE_LIMIT_PER_MINUTE,
  });
  const metricsServer = await buildMetricsServer(metrics, logger);
  return { api, metricsServer, sweeper, webhooks, rooms, metrics };
}
