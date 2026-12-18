import type { FastifyInstance } from 'fastify';
import type { EventBus } from '../events/events.bus.js';
import { EngineAuthError, type MediaEngine } from '../media/media.engine.js';
import { ok, fail } from './response.js';

/**
 * LiveKit calls this with its room and participant events (configure the URL in
 * livekit.yaml). Only calls signed with cog_meet's LiveKit key are accepted.
 */
export function engineWebhookRoute(
  app: FastifyInstance,
  engine: MediaEngine,
  bus: EventBus,
  onEvent: (type: string) => void,
): void {
  app.register(async (scope) => {
    // LiveKit sends `application/webhook+json`; keep the exact body for the signature check.
    scope.addContentTypeParser(
      ['application/webhook+json', 'application/json'],
      { parseAs: 'string', bodyLimit: 1_000_000 },
      (_req, body, done) => {
        done(null, body);
      },
    );

    scope.post('/internal/livekit/webhook', async (request, reply) => {
      let event;
      try {
        event = await engine.verifyWebhook(String(request.body ?? ''), request.headers.authorization);
      } catch (err) {
        if (err instanceof EngineAuthError) {
          reply.code(401);
          return fail('unauthorized');
        }
        throw err;
      }
      if (event) {
        onEvent(event.type);
        await bus.publish(event, request.id);
      }
      return ok('event_received', { forwarded: event !== undefined });
    });
  });
}
