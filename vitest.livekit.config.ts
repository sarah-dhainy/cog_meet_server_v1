import { defineConfig } from 'vitest/config';

// Integration tests against a real LiveKit server (`livekit-server --dev`, or
// the Docker container). Set LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET
// to point elsewhere; defaults are LiveKit's dev values on localhost:7880.
export default defineConfig({
  test: {
    include: ['tests/**/*.integration.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
