import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { eventData, idParams, location, lotOrSerial, pagination, secured } from './schemas.js';

const part = z.object({
  serials: z.array(lotOrSerial).min(1).max(5000).optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  location: location.optional(),
  data: eventData.optional(),
});

/** Goods on their way between partners, loose or in cases: what to expect, receive or call back. */
export const shipmentRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['Shipments'];

    app.get(
      '/v1/shipments',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'Shipments on their way to or from your organisation, the oldest first',
          ...secured,
          querystring: pagination.extend({
            direction: z.enum(['incoming', 'outgoing', 'all']).default('all'),
          }),
        },
      },
      async (request) => services.shipments.list(actorOf(request), request.query),
    );

    app.get(
      '/v1/shipments/:id',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'A shipment on its way, with the serial number of every unit',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.shipments.get(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/shipments/:id/receive',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Receive a shipment, or the units of it that arrived',
          ...secured,
          params: idParams,
          body: part.default({}),
        },
      },
      async (request) => services.shipments.receive(actorOf(request), request.params.id, request.body),
    );

    app.post(
      '/v1/shipments/:id/cancel',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Take back a shipment you sent that has not arrived, or some of its units',
          ...secured,
          params: idParams,
          body: part.default({}),
        },
      },
      async (request) => services.shipments.cancel(actorOf(request), request.params.id, request.body),
    );
  };
