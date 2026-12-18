// The body cog_meet POSTs to a project's webhook_url (W1, conventions §9).

export const WEBHOOK_EVENTS = [
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookBody {
  /** Unique per event; the same event retried keeps the same id (W3). */
  id: string;
  event: WebhookEventName;
  created_at: string;
  tenant: string;
  project: string;
  room: { name: string; created_at: string | null; num_participants: number };
  participant?: {
    identity: string;
    name: string;
    joined_at: string | null;
    attributes: Record<string, string>;
    disconnect_reason: string | null;
  };
}

export interface Delivery {
  id: string;
  tenant: string;
  project: string;
  url: string;
  keyId: string;
  secret: string;
  body: string;
  traceId: string;
  attempts: number;
  status: 'pending' | 'delivered' | 'failed';
  lastStatus?: number | undefined;
  lastError?: string | undefined;
}

/** A finished delivery, kept for the delivery log (no secrets, no body). */
export interface DeliveryRecord {
  id: string;
  event: WebhookEventName;
  tenant: string;
  project: string;
  room: string;
  status: Delivery['status'];
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  updated_at: string;
}
