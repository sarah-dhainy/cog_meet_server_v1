import type { Logger } from 'pino';
import type { EngineEvent } from '../media/media.engine.js';

// Event bus (architecture box "Event bus"). In-memory for the pilot; Redis
// Streams or NATS later, behind the same interface.

/** traceId: the trace of the request that brought the event in (conventions §11). */
export type EventHandler = (event: EngineEvent, traceId: string) => void | Promise<void>;

export interface EventBus {
  publish(event: EngineEvent, traceId: string): Promise<void>;
  subscribe(name: string, handler: EventHandler): void;
}

export class MemoryEventBus implements EventBus {
  private readonly handlers: { name: string; handler: EventHandler }[] = [];

  constructor(private readonly logger: Logger) {}

  subscribe(name: string, handler: EventHandler): void {
    this.handlers.push({ name, handler });
  }

  /** Every subscriber gets the event; one failing subscriber never stops the others. */
  async publish(event: EngineEvent, traceId: string): Promise<void> {
    await Promise.all(
      this.handlers.map(async ({ name, handler }) => {
        try {
          await handler(event, traceId);
        } catch (err) {
          this.logger.error(
            {
              event: 'exception.server_error',
              trace_id: traceId,
              err,
              context: { subscriber: name, event_type: event.type, event_id: event.id },
            },
            'event subscriber failed',
          );
        }
      }),
    );
  }
}
