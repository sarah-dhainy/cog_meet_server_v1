import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config/config.js';
import { LiveKitEngine } from './media/livekit.engine.js';
import { createLogger } from './observability/logger.js';
import { loadTenantsFile } from './tenants/tenants.file.js';

async function main(): Promise<void> {
  // Refuse to start on bad config, and say which key (conventions §10).
  let config;
  let tenants;
  try {
    config = loadConfig();
    tenants = loadTenantsFile(config.COGMEET_TENANTS_FILE);
  } catch (err) {
    process.stderr.write(
      `cog_meet_server cannot start.\n${err instanceof ConfigError ? err.message : (err as Error).message}\n`,
    );
    process.exit(1);
  }

  const logger = createLogger({ app: config.LOG_APP, env: config.COGMEET_ENV, level: config.LOG_LEVEL });
  const engine = new LiveKitEngine(
    config.COGMEET_LIVEKIT_URL,
    config.COGMEET_LIVEKIT_API_KEY,
    config.COGMEET_LIVEKIT_API_SECRET,
  );
  const app = await createApp({ config, tenants, engine, logger });

  try {
    await engine.listRooms();
  } catch (err) {
    // Not fatal: LiveKit may still be starting. Calls will fail until it answers.
    logger.warn(
      { event: 'engine.unreachable', err, context: { url: config.COGMEET_LIVEKIT_URL } },
      'LiveKit did not answer at start',
    );
  }

  await app.api.listen({ host: config.COGMEET_API_HOST, port: config.COGMEET_API_PORT });
  await app.metricsServer.listen({ host: config.COGMEET_METRICS_HOST, port: config.COGMEET_METRICS_PORT });
  app.sweeper.start(config.COGMEET_ROOM_SWEEP_SECONDS);
  logger.info(
    {
      event: 'server.started',
      context: {
        version: process.env.npm_package_version ?? '1.0.0',
        api: `${config.COGMEET_API_HOST}:${config.COGMEET_API_PORT}`,
        metrics: `${config.COGMEET_METRICS_HOST}:${config.COGMEET_METRICS_PORT}`,
        tenants: tenants.map((t) => t.slug),
      },
    },
    'cog_meet_server v1 started',
  );

  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info(
      { event: 'server.stopping', context: { signal, pending_webhooks: app.webhooks.pendingCount() } },
      'shutting down',
    );
    app.sweeper.stop();
    await Promise.allSettled([app.api.close(), app.metricsServer.close()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('unhandledRejection', (err) => {
    logger.error(
      { event: 'exception.server_error', err, context: { kind: 'unhandled_rejection' } },
      'unhandled rejection',
    );
  });
}

void main();
