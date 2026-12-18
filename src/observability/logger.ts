import { pino, type Logger } from 'pino';

// docs/conventions.md §11: one JSON object per line, `timestamp`, `service`,
// `level`, `message`, `event`, and the request fields. Labels (app, env, service,
// level, tenant) are taken from these fields by the log shipper; room, user,
// path and trace id stay in the line, never as labels.

export type LogLevel = 'debug' | 'info' | 'warning' | 'error';

const toPino: Record<LogLevel, pino.Level> = {
  debug: 'debug',
  info: 'info',
  warning: 'warn',
  error: 'error',
};

export function createLogger(opts: {
  app: string;
  env: string;
  level: LogLevel;
  destination?: pino.DestinationStream;
}): Logger {
  return pino(
    {
      level: toPino[opts.level],
      messageKey: 'message',
      base: { service: 'server', app: opts.app, env: opts.env },
      timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
      formatters: {
        level: (label) => ({ level: label === 'warn' ? 'warning' : label }),
      },
      redact: {
        paths: ['req.headers.authorization', 'token', 'secret', '*.secret', '*.token'],
        censor: '[redacted]',
      },
    },
    opts.destination,
  );
}

export type { Logger };
