// Webhooks (architecture box "Webhooks"): turn engine events into signed calls
// to each project's webhook_url, and retry until the app answers 2xx (W1–W3).
// The queue and delivery log are in memory for the pilot (O3): a restart drops
// pending retries. A durable queue (Redis) replaces it behind the same service.

import type { Logger } from 'pino';
import type { EngineEvent } from '../media/media.engine.js';
import { parseEngineRoomName } from '../rooms/room-names.js';
import type { TenantStore } from '../tenants/tenants.store.js';
import { signWebhook } from './webhooks.signing.js';
import type { Delivery, DeliveryRecord, WebhookBody, WebhookEventName } from './webhooks.types.js';

export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ status: number }>;
export type Schedule = (fn: () => void, ms: number) => void;

export interface WebhookMetrics {
  delivery(tenant: string, result: 'delivered' | 'retry' | 'failed'): void;
}

export interface WebhookOptions {
  fetch?: Fetch;
  schedule?: Schedule;
  /** Attempts before giving up. Default 15 (about 1.5 hours with the backoff below). */
  maxAttempts?: number;
  /** First retry delay; doubles each time up to maxDelayMs. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  metrics?: WebhookMetrics;
  /** How many finished deliveries to keep for the delivery log. */
  logSize?: number;
}

const iso = (d: Date | undefined): string | null => (d ? d.toISOString() : null);

const defaultSchedule: Schedule = (fn, ms) => {
  setTimeout(fn, ms).unref();
};

export class WebhooksService {
  private readonly fetch: Fetch;
  private readonly schedule: Schedule;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;
  private readonly logSize: number;
  private readonly pending = new Map<string, Delivery>();
  private readonly log: DeliveryRecord[] = [];
  private readonly metaById = new Map<string, { event: WebhookEventName; room: string }>();

  constructor(
    private readonly tenants: TenantStore,
    private readonly logger: Logger,
    private readonly opts: WebhookOptions = {},
  ) {
    this.fetch = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
    this.schedule = opts.schedule ?? defaultSchedule;
    this.maxAttempts = opts.maxAttempts ?? 15;
    this.baseDelayMs = opts.baseDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 10 * 60_000;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.logSize = opts.logSize ?? 500;
  }

  /** Build the app-facing body for an engine event, or undefined if no project owns the room. */
  toBody(event: EngineEvent): { body: WebhookBody; tenant: string; project: string } | undefined {
    const parsed = parseEngineRoomName(event.room.name);
    if (!parsed) return undefined;
    const body: WebhookBody = {
      id: event.id,
      event: event.type,
      created_at: event.createdAt.toISOString(),
      tenant: parsed.tenant,
      project: parsed.project,
      room: {
        name: parsed.room,
        created_at: iso(event.room.createdAt),
        num_participants: event.room.numParticipants,
      },
      ...(event.participant
        ? {
            participant: {
              identity: event.participant.identity,
              name: event.participant.name,
              joined_at: iso(event.participant.joinedAt),
              attributes: event.participant.attributes,
              disconnect_reason: event.participant.disconnectReason ?? null,
            },
          }
        : {}),
    };
    return { body, tenant: parsed.tenant, project: parsed.project };
  }

  /** Queue an engine event for delivery. Duplicates of a pending id are ignored. */
  async handle(event: EngineEvent, traceId: string): Promise<void> {
    const built = this.toBody(event);
    if (!built) return;
    const owner = this.tenants.findProject(built.tenant, built.project);
    const url = owner?.project.webhookUrl;
    const key = owner?.project.keys[0];
    if (!owner || !url || !key) return;
    if (this.pending.has(event.id)) return;

    const delivery: Delivery = {
      id: event.id,
      tenant: built.tenant,
      project: built.project,
      url,
      keyId: key.id,
      secret: key.secret,
      body: JSON.stringify(built.body),
      traceId,
      attempts: 0,
      status: 'pending',
    };
    this.pending.set(delivery.id, delivery);
    this.metaById.set(delivery.id, { event: built.body.event, room: built.body.room.name });
    await this.attempt(delivery);
  }

  private delayFor(attempt: number): number {
    return Math.min(this.baseDelayMs * 2 ** (attempt - 1), this.maxDelayMs);
  }

  private async attempt(d: Delivery): Promise<void> {
    d.attempts++;
    const fields = {
      trace_id: d.traceId,
      tenant: d.tenant,
      project: d.project,
      room: this.metaById.get(d.id)?.room,
      context: { webhook_id: d.id, attempt: d.attempts, event_type: this.metaById.get(d.id)?.event },
    };
    try {
      const token = await signWebhook(d.body, d.keyId, d.secret);
      const res = await this.fetch(d.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/webhook+json',
          // Raw JWT, exactly like LiveKit's own webhooks (see webhooks.signing.ts).
          authorization: token,
          'x-trace-id': d.traceId,
          'x-cogmeet-webhook-id': d.id,
          'user-agent': 'cog_meet/1',
        },
        body: d.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      d.lastStatus = res.status;
      d.lastError = undefined;
      if (res.status >= 200 && res.status < 300) {
        this.finish(d, 'delivered');
        this.logger.info({ ...fields, event: 'webhook.delivered', status: res.status }, 'webhook delivered');
        return;
      }
      d.lastError = `http_${res.status}`;
    } catch (err) {
      d.lastError = (err as Error).name === 'TimeoutError' ? 'timeout' : (err as Error).message;
    }

    if (d.attempts >= this.maxAttempts) {
      this.finish(d, 'failed');
      this.logger.error(
        {
          ...fields,
          event: 'webhook.failed',
          status: d.lastStatus,
          context: { ...fields.context, error: d.lastError },
        },
        'webhook gave up after the last retry',
      );
      return;
    }
    const delay = this.delayFor(d.attempts);
    this.opts.metrics?.delivery(d.tenant, 'retry');
    this.logger.warn(
      {
        ...fields,
        event: 'webhook.retry_scheduled',
        status: d.lastStatus,
        context: { ...fields.context, error: d.lastError, retry_in_ms: delay },
      },
      'webhook not accepted, will retry',
    );
    this.schedule(() => {
      void this.attempt(d);
    }, delay);
  }

  private finish(d: Delivery, status: 'delivered' | 'failed'): void {
    d.status = status;
    this.pending.delete(d.id);
    this.opts.metrics?.delivery(d.tenant, status);
    const meta = this.metaById.get(d.id);
    this.metaById.delete(d.id);
    this.log.unshift({
      id: d.id,
      event: meta?.event ?? 'room_started',
      tenant: d.tenant,
      project: d.project,
      room: meta?.room ?? '',
      status,
      attempts: d.attempts,
      last_status: d.lastStatus ?? null,
      last_error: d.lastError ?? null,
      updated_at: new Date().toISOString(),
    });
    this.log.length = Math.min(this.log.length, this.logSize);
  }

  /** Recent finished deliveries for one project (the delivery log). */
  deliveries(tenant: string, project: string): DeliveryRecord[] {
    return this.log.filter((r) => r.tenant === tenant && r.project === project);
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
