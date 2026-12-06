import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';

// In development the API runs separately; Vite forwards API calls to it so the app stays same-origin.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';

/** Like docker/nginx.conf: GS1 resolver requests go to the API, browsers get the verification page. */
function forResolverOnly(req: IncomingMessage): string | undefined {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const resolver =
    url.searchParams.has('linkType') || /application\/(linkset\+)?json/i.test(req.headers.accept ?? '');
  return resolver ? undefined : req.url;
}

const proxy: Record<string, string | ProxyOptions> = {
  '/v1': apiTarget,
  '/docs': apiTarget,
  '/healthz': apiTarget,
  '/.well-known/gs1resolver': apiTarget,
  '/01/': { target: apiTarget, bypass: forResolverOnly },
};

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
