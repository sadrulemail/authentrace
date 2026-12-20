import { CONTAINER_KINDS, CONTAINER_STATUSES } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import { MAX_CONTAINER_UNITS } from '../services/containers.js';
import type { Services } from '../services/index.js';
import { eventData, idParams, location, lotOrSerial, pagination, secured } from './schemas.js';

const occurredAt = z.iso.datetime({ offset: true }).optional();

const move = z.object({ occurredAt, location: location.optional(), data: eventData.optional() });

const lotContents = z
  .object({
    lotId: z.uuid(),
    serials: z.array(lotOrSerial).min(1).max(MAX_CONTAINER_UNITS).optional(),
    quantity: z.number().int().min(1).max(MAX_CONTAINER_UNITS).optional(),
  })
  .refine((value) => !(value.serials && value.quantity), 'give serials or a quantity, not both');

/**
 * Cases and pallets identified by an SSCC (GS1 AI 00). Units packed into one move with it:
 * shipping, receiving and unpacking append signed events to every lot inside.
 */
export const containerRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['Cases and pallets'];

    app.get(
      '/v1/containers',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'Cases and pallets your organisation packed, holds, is due to receive or handled',
          ...secured,
          querystring: pagination.extend({ status: z.enum(CONTAINER_STATUSES).optional() }),
        },
      },
      async (request) => services.containers.list(actorOf(request), request.query),
    );

    app.get(
      '/v1/containers/sscc/:sscc',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'Look up a case or pallet by its SSCC (as scanned from its label)',
          ...secured,
          params: z.object({ sscc: z.string().regex(/^\d{18}$/, 'an 18-digit SSCC') }),
        },
      },
      async (request) => services.containers.getBySscc(actorOf(request), request.params.sscc),
    );

    app.get(
      '/v1/containers/:id',
      {
        config: { apiKeyScope: 'read' },
        schema: { tags, summary: 'A case or pallet: contents and history', ...secured, params: idParams },
      },
      async (request) => services.containers.get(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/containers/:id/label',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'Logistic label: SSCC as a GS1 Digital Link QR code (SVG), human-readable SSCC, contents',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.containers.label(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/containers',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Pack units into a new case or pallet (allocates an SSCC from your GS1 Company Prefix)',
          ...secured,
          body: z.object({
            kind: z.enum(CONTAINER_KINDS).default('case'),
            label: z.string().trim().max(80).optional(),
            contents: z.array(lotContents).min(1).max(50),
            occurredAt,
            location: location.optional(),
          }),
        },
      },
      async (request, reply) => {
        const container = await services.containers.pack(actorOf(request), request.body);
        reply.code(201);
        return container;
      },
    );

    app.post(
      '/v1/containers/:id/ship',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Ship a case or pallet you hold, with everything in it',
          ...secured,
          params: idParams,
          body: move.extend({ recipientOrgId: z.uuid() }),
        },
      },
      async (request) => services.containers.ship(actorOf(request), request.params.id, request.body),
    );

    app.post(
      '/v1/containers/:id/cancel-shipment',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Take back a case or pallet you shipped that has not been received',
          ...secured,
          params: idParams,
          body: move.default({}),
        },
      },
      async (request) =>
        services.containers.cancelShipment(actorOf(request), request.params.id, request.body),
    );

    app.post(
      '/v1/containers/:id/receive',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Receive a case or pallet shipped to your organisation',
          ...secured,
          params: idParams,
          body: move.default({}),
        },
      },
      async (request) => services.containers.receive(actorOf(request), request.params.id, request.body),
    );

    app.post(
      '/v1/containers/:id/unpack',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags,
          summary: 'Unpack a case or pallet you hold: its units become loose stock again',
          ...secured,
          params: idParams,
          body: move.default({}),
        },
      },
      async (request) => services.containers.unpack(actorOf(request), request.params.id, request.body),
    );
  };
