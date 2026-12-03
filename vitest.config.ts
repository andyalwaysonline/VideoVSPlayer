import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 180000,
    hookTimeout: 180000,
    include: ['tests/**/*.test.ts'],
    pool: 'forks',
  },
});
