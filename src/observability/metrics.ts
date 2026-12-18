import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { MediaEngine } from '../media/media.engine.js';
import { parseEngineRoomName } from '../rooms/room-names.js';

// O2 + conventions §11: Prometheus metrics on /internal/metrics (a private
// port), names start with `cogmeet_`. Once a dashboard uses a name, it is frozen.
// Media-level metrics (bitrate, packet loss, per-node CPU) come from LiveKit's
// own Prometheus endpoint (prometheus_port in its config), scraped beside these.

interface EngineSnapshot {
  up: boolean;
  rooms: Map<string, number>;
  participants: Map<string, number>;
}

async function takeSnapshot(engine: MediaEngine): Promise<EngineSnapshot> {
  const rooms = new Map<string, number>();
  const participants = new Map<string, number>();
  try {
    for (const r of await engine.listRooms()) {
      const tenant = parseEngineRoomName(r.name)?.tenant ?? 'unknown';
      rooms.set(tenant, (rooms.get(tenant) ?? 0) + 1);
      participants.set(tenant, (participants.get(tenant) ?? 0) + r.numParticipants);
    }
    return { up: true, rooms, participants };
  } catch {
    return { up: false, rooms, participants };
  }
}

export class Metrics {
  readonly registry = new Registry();

  readonly httpRequests = new Counter({
    name: 'cogmeet_http_requests_total',
    help: 'API requests by method, route template and status code',
    labelNames: ['method', 'route', 'status'] as const,
    registers: [this.registry],
  });

  readonly httpDuration = new Histogram({
    name: 'cogmeet_http_request_duration_seconds',
    help: 'API request duration',
    labelNames: ['method', 'route'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.registry],
  });

  readonly tokensIssued = new Counter({
    name: 'cogmeet_tokens_issued_total',
    help: 'Join tokens issued',
    labelNames: ['tenant'] as const,
    registers: [this.registry],
  });

  readonly joinsRefused = new Counter({
    name: 'cogmeet_joins_refused_total',
    help: 'Token requests refused by a plan limit',
    labelNames: ['tenant', 'reason'] as const,
    registers: [this.registry],
  });

  readonly webhookDeliveries = new Counter({
    name: 'cogmeet_webhook_deliveries_total',
    help: 'Webhook delivery attempts by result (delivered, retry, failed)',
    labelNames: ['tenant', 'result'] as const,
    registers: [this.registry],
  });

  readonly engineEvents = new Counter({
    name: 'cogmeet_engine_events_total',
    help: 'Events received from the media engine',
    labelNames: ['event'] as const,
    registers: [this.registry],
  });

  readonly roomsSwept = new Counter({
    name: 'cogmeet_rooms_closed_at_limit_total',
    help: 'Rooms closed because they reached max_room_minutes',
    labelNames: ['tenant'] as const,
    registers: [this.registry],
  });

  constructor(engine: MediaEngine) {
    collectDefaultMetrics({ register: this.registry, prefix: 'cogmeet_' });

    // prom-client collects all metrics in parallel, so the three gauges share
    // one engine call per scrape instead of each asking LiveKit.
    let pending: Promise<EngineSnapshot> | undefined;
    const snapshot = (): Promise<EngineSnapshot> => {
      pending ??= takeSnapshot(engine).finally(() => setTimeout(() => (pending = undefined), 1000).unref());
      return pending;
    };

    new Gauge({
      name: 'cogmeet_rooms',
      help: 'Open rooms per tenant',
      labelNames: ['tenant'] as const,
      registers: [this.registry],
      async collect() {
        const s = await snapshot();
        this.reset();
        for (const [tenant, n] of s.rooms) this.set({ tenant }, n);
      },
    });
    new Gauge({
      name: 'cogmeet_participants',
      help: 'Participants in open rooms per tenant',
      labelNames: ['tenant'] as const,
      registers: [this.registry],
      async collect() {
        const s = await snapshot();
        this.reset();
        for (const [tenant, n] of s.participants) this.set({ tenant }, n);
      },
    });
    new Gauge({
      name: 'cogmeet_engine_up',
      help: '1 if the media engine answered the last scrape, else 0',
      registers: [this.registry],
      async collect() {
        this.set((await snapshot()).up ? 1 : 0);
      },
    });
  }
}
