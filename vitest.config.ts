import { defineConfig } from 'vitest/config';

// Unit tests: beside the code, fake engine, no network (docs/conventions.md §12).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
