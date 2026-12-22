import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_VERSION } from '../lib/version.js';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { ANALYTICS_PERIODS } from '../services/insights.js';
import { assertCanWrite } from '../services/util.js';
import { countryCode, pagination, secured, verdict } from './schemas.js';

export const publicRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/v1/verify',
      {
        config: { rateLimit: { max: services.config.rateLimit.verify, timeWindow: '1 minute' } },
        schema: {
          tags: ['Public'],
          summary: 'Verify a product code (what every QR scan calls). Records the scan.',
          body: z.object({
            gtin: z.string().min(1).max(32),
            lot: z.string().min(1).max(64),
            serial: z.string().min(1).max(64),
            signature: z.string().max(200).optional(),
            pin: z.string().max(20).optional(),
            deviceId: z.string().min(8).max(100),
            lat: z.number().min(-90).max(90).optional(),
            lng: z.number().min(-180).max(180).optional(),
            country: countryCode.optional(),
            piccData: z
              .string()
              .regex(/^[0-9A-Fa-f]{32}$/)
              .optional()
              .describe('The encrypted tag data a secure NFC tag (NTAG 424 DNA) adds to the tapped URL'),
            cmac: z
              .string()
              .regex(/^[0-9A-Fa-f]{16}$/)
              .optional()
              .describe('The message code the tag adds next to piccData'),
            ownerKey: z
              .string()
              .regex(/^[A-Za-z0-9_-]{32}$/)
              .optional()
              .describe('The owner key on the phone of the registered owner'),
          }),
        },
      },
      async (request) => {
        const header = services.config.geoCountryHeader;
        const hint = header ? request.headers[header] : undefined;
        const { piccData, cmac, ...body } = request.body;
        const nfc = piccData && cmac ? { picc: piccData, cmac } : undefined;
        return services.verification.verify(
          { ...body, nfc },
          {
            userAgent: request.headers['user-agent'],
            countryHint: typeof hint === 'string' ? hint : undefined,
          },
        );
      },
    );

    app.get(
      '/v1/public/anchors/:root',
      {
        schema: {
          tags: ['Public'],
          summary: 'An anchored Merkle root with all its event hashes, for independent re-computation',
          params: z.object({ root: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }),
        },
      },
      async (request) => services.anchors.publicAnchor(request.params.root),
    );

    app.get(
      '/v1/meta',
      { schema: { tags: ['Public'], summary: 'Platform and blockchain configuration' } },
      async () => ({
        name: 'AuthenTrace',
        version: API_VERSION,
        verifyBaseUrl: services.config.publicVerifyUrl,
        chain: services.chain.info,
        /** Whether the platform sends email: notifications and password links. */
        email: services.emails.enabled,
      }),
    );

    app.get('/healthz', { schema: { hide: true } }, async (_request, reply) => {
      try {
        await services.db.query('SELECT 1');
        return { status: 'ok' };
      } catch {
        reply.code(503);
        return { status: 'unavailable' };
      }
    });

    // ------------------------------------------------------------------ authenticated insights

    app.get(
      '/v1/stats',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: { tags: ['Insights'], summary: 'Dashboard figures for your organisation', ...secured },
      },
      async (request) => services.insights.stats(actorOf(request)),
    );

    app.get(
      '/v1/alerts',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Insights'],
          summary: 'Suspicious and counterfeit scans of your products',
          ...secured,
          querystring: pagination.extend({ verdict: verdict.optional() }),
        },
      },
      async (request) => services.insights.alerts(actorOf(request), request.query),
    );

    app.get(
      '/v1/analytics/scans',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Insights'],
          summary: 'Consumer scans over a period: trend, countries, products and why scans were flagged',
          ...secured,
          querystring: z.object({
            days: z.coerce
              .number()
              .pipe(z.union(ANALYTICS_PERIODS.map((days) => z.literal(days))))
              .default(30),
            productId: z.uuid().optional(),
          }),
        },
      },
      async (request) => services.insights.scanAnalytics(actorOf(request), request.query),
    );

    app.get(
      '/v1/anchors',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Anchors'],
          summary: 'Merkle roots anchored on-chain',
          ...secured,
          querystring: pagination,
        },
      },
      async (request) => services.anchors.list(request.query),
    );

    app.post(
      '/v1/anchors/run',
      {
        // Every run can send a paid transaction.
        config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Anchors'],
          summary: 'Anchor pending events now instead of waiting for the schedule',
          ...secured,
        },
      },
      async (request) => {
        assertCanWrite(actorOf(request));
        return { anchor: await services.anchors.anchorPending() };
      },
    );
  };
