import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const valid = {
  COGMEET_ENV: 'local',
  COGMEET_PUBLIC_URL: 'ws://localhost:7880',
  COGMEET_API_PORT: '8080',
  COGMEET_TENANTS_FILE: './tenants.local.yaml',
  COGMEET_LIVEKIT_URL: 'http://localhost:7880',
  COGMEET_LIVEKIT_API_KEY: 'devkey',
  COGMEET_LIVEKIT_API_SECRET: 'secret',
  LOG_APP: 'cog-meet',
};

describe('config', () => {
  it('loads a valid local config with defaults', () => {
    const c = loadConfig(valid);
    expect(c.COGMEET_API_PORT).toBe(8080);
    expect(c.COGMEET_TOKEN_TTL_MINUTES).toBe(240);
    expect(c.COGMEET_METRICS_HOST).toBe('127.0.0.1');
    expect(c.LOG_LEVEL).toBe('info');
  });

  it('refuses to start and names every missing key', () => {
    const { COGMEET_LIVEKIT_API_KEY: _k, LOG_APP: _l, ...rest } = valid;
    try {
      loadConfig(rest);
      expect.fail('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).problems).toEqual(
        expect.arrayContaining(['COGMEET_LIVEKIT_API_KEY: missing', 'LOG_APP: missing']),
      );
    }
  });

  it('names a malformed key with the reason', () => {
    expect(() => loadConfig({ ...valid, COGMEET_PUBLIC_URL: 'http://x' })).toThrow(
      /COGMEET_PUBLIC_URL: must start with ws/,
    );
  });

  it('outside local, needs wss and a long LiveKit secret', () => {
    try {
      loadConfig({ ...valid, COGMEET_ENV: 'production' });
      expect.fail('should throw');
    } catch (err) {
      const problems = (err as ConfigError).problems.join('\n');
      expect(problems).toMatch(/COGMEET_LIVEKIT_API_SECRET: must be at least 32/);
      expect(problems).toMatch(/COGMEET_PUBLIC_URL: must use wss/);
    }
  });
});
