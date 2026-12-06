import {
  REPORT_CATEGORIES,
  REPORT_DESCRIPTION_MAX,
  REPORT_DESCRIPTION_MIN,
  REPORT_STATUSES,
} from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { countryCode, idParams, pagination, secured } from './schemas.js';

const category = z.enum(REPORT_CATEGORIES);
const status = z.enum(REPORT_STATUSES);

/** Consumers report problems from the verification page; brand owners work through them in the portal. */
export const reportRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/v1/reports',
      {
        config: { rateLimit: { max: services.config.rateLimit.report, timeWindow: '1 minute' } },
        schema: {
          tags: ['Public'],
          summary: 'Report a problem with a product (no sign-in). Returns a reference for follow-up.',
          body: z.object({
            gtin: z.string().min(1).max(32),
            lot: z.string().max(64).optional(),
            serial: z.string().max(64).optional(),
            category,
            description: z.string().trim().min(REPORT_DESCRIPTION_MIN).max(REPORT_DESCRIPTION_MAX),
            purchasePlace: z.string().trim().max(200).optional(),
            purchasedOn: z.iso
              .date()
              .refine((value) => value <= new Date().toISOString().slice(0, 10), 'cannot be in the future')
              .optional(),
            contact: z.string().trim().max(200).optional(),
            lang: z.enum(['en', 'bn']).default('en'),
            deviceId: z.string().min(8).max(100),
            country: countryCode.optional(),
          }),
        },
      },
      async (request, reply) => {
        const header = services.config.geoCountryHeader;
        const hint = header ? request.headers[header] : undefined;
        const receipt = await services.reports.submit(request.body, {
          countryHint: typeof hint === 'string' ? hint : undefined,
        });
        reply.code(receipt.duplicate ? 200 : 201);
        return receipt;
      },
    );

    app.get(
      '/v1/reports',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Reports'],
          summary: 'Consumer reports on the products and units your organisation is responsible for',
          ...secured,
          querystring: pagination.extend({ status: status.optional(), category: category.optional() }),
        },
      },
      async (request) => services.reports.list(actorOf(request), request.query),
    );

    app.patch(
      '/v1/reports/:id',
      {
        config: { apiKeyScope: 'reports:write' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Reports'],
          summary: "Change a report's status, with a note for the case history (brand owner or platform)",
          ...secured,
          params: idParams,
          body: z.object({ status, note: z.string().trim().max(2000).optional() }),
        },
      },
      async (request) => services.reports.update(actorOf(request), request.params.id, request.body),
    );
  };
