import { NOTICE_KINDS } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../services/index.js';
import { pagination } from './schemas.js';

/** The unit, as printed in its code. */
const unit = {
  gtin: z.string().min(1).max(32),
  lot: z.string().min(1).max(64),
  serial: z.string().min(1).max(64),
};
const ownerKey = z.string().regex(/^[A-Za-z0-9_-]{32}$/, 'the owner key saved on your phone');
const deviceId = z.string().min(8).max(100);

/**
 * Consumer endpoints, no sign-in: the ownership registry, the public safety alerts list, recall
 * checks for saved products and product passports.
 */
export const ownerRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const limited = { rateLimit: { max: services.config.rateLimit.report, timeWindow: '1 minute' } };

    app.post(
      '/v1/ownership/register',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary:
            'Register as the owner of a sold unit with its scratch-off PIN. Returns the owner key to keep on the phone.',
          body: z.object({ ...unit, pin: z.string().max(20).optional(), deviceId }),
        },
      },
      async (request, reply) => {
        const { pin, deviceId: device, ...code } = request.body;
        const owner = await services.ownership.register(code, { pin, deviceId: device });
        reply.code(201);
        return owner;
      },
    );

    app.post(
      '/v1/ownership/status',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary: 'The owner’s view of their unit: owner number, stolen flag, pending transfer',
          body: z.object({ ...unit, ownerKey }),
        },
      },
      async (request) => {
        const { ownerKey: key, ...code } = request.body;
        return services.ownership.status(code, key);
      },
    );

    app.post(
      '/v1/ownership/transfer',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary: 'Start a transfer: returns a one-time code (valid 7 days) the owner gives the next owner',
          body: z.object({ ...unit, ownerKey }),
        },
      },
      async (request) => {
        const { ownerKey: key, ...code } = request.body;
        return services.ownership.createTransfer(code, key);
      },
    );

    app.post(
      '/v1/ownership/transfer/cancel',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary: 'Cancel a pending transfer',
          body: z.object({ ...unit, ownerKey }),
        },
      },
      async (request) => {
        const { ownerKey: key, ...code } = request.body;
        return services.ownership.cancelTransfer(code, key);
      },
    );

    app.post(
      '/v1/ownership/accept',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary: 'Take over a unit with the transfer code from its owner. Returns the new owner key.',
          body: z.object({ ...unit, transferCode: z.string().min(10).max(20), deviceId }),
        },
      },
      async (request) => {
        const { transferCode, deviceId: device, ...code } = request.body;
        return services.ownership.accept(code, { transferCode, deviceId: device });
      },
    );

    app.post(
      '/v1/ownership/stolen',
      {
        config: limited,
        schema: {
          tags: ['Ownership'],
          summary: 'Report the unit stolen (anyone who scans it is warned), or found again',
          body: z.object({ ...unit, ownerKey, stolen: z.boolean() }),
        },
      },
      async (request) => {
        const { ownerKey: key, stolen, ...code } = request.body;
        return services.ownership.setStolen(code, key, stolen);
      },
    );

    // ------------------------------------------------------------------ safety alerts

    app.get(
      '/v1/public/alerts',
      {
        schema: {
          tags: ['Public'],
          summary: 'Recalled lots and published counterfeit warnings and safety notices, newest first',
          querystring: pagination.extend({
            q: z.string().max(100).optional().describe('Part of a product name, a GTIN or a title'),
            kind: z.enum(['recall', ...NOTICE_KINDS]).optional(),
          }),
        },
      },
      async (request) => services.notices.publicAlerts(request.query),
    );

    app.post(
      '/v1/public/watch',
      {
        config: { rateLimit: { max: services.config.rateLimit.verify, timeWindow: '1 minute' } },
        schema: {
          tags: ['Public'],
          summary:
            'Recalls and warnings for the products a phone keeps in its list (by product and lot; records no scan)',
          body: z.object({
            lots: z
              .array(z.object({ gtin: z.string().min(1).max(32), lot: z.string().min(1).max(64) }))
              .max(50),
          }),
        },
      },
      async (request) => services.notices.watch(request.body.lots),
    );

    app.get(
      '/v1/public/products/:gtin/passport',
      {
        schema: {
          tags: ['Public'],
          summary:
            'A product’s Digital Product Passport: materials, substances, packaging, repair, recycling',
          params: z.object({ gtin: z.string().regex(/^\d{8,14}$/) }),
        },
      },
      async (request) => services.products.publicPassport(request.params.gtin),
    );
  };
