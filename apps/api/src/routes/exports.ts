import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { secured } from './schemas.js';

const day = z.iso.date();

/** Regulatory exports: spreadsheets that open in any spreadsheet program. */
export const exportRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/v1/exports/fsma204',
      {
        config: { apiKeyScope: 'read' },
        onRequest: [app.authenticate],
        schema: {
          tags: ['Lots'],
          summary: 'FSMA 204 sortable spreadsheet (CSV) of Key Data Elements per Critical Tracking Event',
          description:
            'Transformation (lot creation), shipping and receiving events of the lots you can see, one row per ' +
            'event, sorted by traceability lot code and time: the electronic sortable spreadsheet FDA can request ' +
            'under 21 CFR 1.1455(c)(3)(ii). Without `lotId`, only food products are included.',
          ...secured,
          querystring: z
            .object({
              lotId: z.uuid().optional(),
              gtin: z
                .string()
                .regex(/^\d{14}$/, 'a 14-digit GTIN')
                .optional(),
              from: day.optional(),
              to: day.optional(),
            })
            .refine(
              (query) => !query.from || !query.to || query.from <= query.to,
              '"from" must not be after "to"',
            ),
        },
      },
      async (request, reply) => {
        const result = await services.exports.fsma204(actorOf(request), request.query);
        reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="${result.filename}"`)
          .header('x-row-count', String(result.rows));
        return result.csv;
      },
    );
  };
