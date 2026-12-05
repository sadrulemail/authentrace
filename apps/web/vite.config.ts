import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// In development the API runs separately; Vite forwards API calls to it so the app stays same-origin.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';
const proxy = { '/v1': apiTarget, '/docs': apiTarget, '/healthz': apiTarget };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // One .env for the whole repository; only VITE_* variables reach the browser bundle.
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  resolve: {
    alias: {
      // Build from the core sources: no separate build step, and one copy of the crypto code.
      '@authentrace/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
  server: { port: 5173, strictPort: true, proxy },
  preview: { port: 4173, proxy },
  build: { sourcemap: true, target: 'es2022' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
