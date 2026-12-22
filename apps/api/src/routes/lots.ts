import { RECALL_SEVERITIES } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import {
  arrayPage,
  attributes,
  countryCode,
  displayName,
  eventData,
  eventType,
  idParams,
  itemStatus,
  location,
  lotOrSerial,
  pagination,
  productCategory,
  productLinks,
  productPassport,
  secured,
  webUrl,
} from './schemas.js';

export const lotRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);

    // ------------------------------------------------------------------ products

    app.get(
      '/v1/products',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Products'],
          summary: 'List products (the X-Total-Count header has the number of matches)',
          ...secured,
          querystring: arrayPage.extend({
            category: productCategory.optional(),
            search: z.string().max(100).optional().describe('Part of the name or GTIN'),
          }),
        },
      },
      async (request, reply) => {
        const { total, products } = await services.products.list(actorOf(request), request.query);
        reply.header('X-Total-Count', total);
        return products;
      },
    );

    app.post(
      '/v1/products',
      {
        config: { apiKeyScope: 'products:write' },
        schema: {
          tags: ['Products'],
          summary: 'Register a product (manufacturers)',
          ...secured,
          body: z.object({
            gtin: z.string().regex(/^\d{8}$|^\d{12,14}$/, 'a GTIN-8, -12, -13 or -14'),
            name: displayName(160),
            category: productCategory,
            description: z.string().max(2000).optional(),
            attributes: attributes.optional(),
            imageUrl: webUrl.optional(),
            links: productLinks.optional(),
            passport: productPassport.optional(),
          }),
        },
      },
      async (request, reply) => {
        const product = await services.products.create(actorOf(request), request.body);
        reply.code(201);
        return product;
      },
    );

    app.get(
      '/v1/products/:id',
      {
        config: { apiKeyScope: 'read' },
        schema: { tags: ['Products'], summary: 'Get a product', ...secured, params: idParams },
      },
      async (request) => services.products.get(actorOf(request), request.params.id),
    );

    app.patch(
      '/v1/products/:id',
      {
        config: { apiKeyScope: 'products:write' },
        schema: {
          tags: ['Products'],
          summary:
            'Edit a product: name, description, passport attributes and data (materials, substances, packaging, ' +
            'repair, recycling), image and GS1 Digital Link records (its manufacturer)',
          ...secured,
          params: idParams,
          body: z
            .object({
              name: displayName(160),
              description: z.string().max(2000),
              attributes,
              imageUrl: webUrl.nullable(),
              links: productLinks,
              passport: productPassport,
            })
            .partial()
            .refine((patch) => Object.keys(patch).length > 0, 'nothing to change'),
        },
      },
      async (request) => services.products.update(actorOf(request), request.params.id, request.body),
    );

    // ------------------------------------------------------------------ lots

    app.get(
      '/v1/lots',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Lots'],
          summary:
            'List production lots visible to your organisation (the X-Total-Count header has the number of matches)',
          ...secured,
          querystring: arrayPage.extend({
            status: z.enum(['active', 'recalled']).optional(),
            productId: z.uuid().optional(),
            search: z
              .string()
              .max(100)
              .optional()
              .describe('Part of the lot number, product name or GTIN, or a whole serial number'),
            packable: z
              .enum(['true', 'false'])
              .optional()
              .describe('Only lots with loose units you hold, with `packableUnits` for each'),
          }),
        },
      },
      async (request, reply) => {
        const { total, lots } = await services.lots.list(actorOf(request), {
          ...request.query,
          packable: request.query.packable === 'true',
        });
        reply.header('X-Total-Count', total);
        return lots;
      },
    );

    app.post(
      '/v1/lots',
      {
        config: { apiKeyScope: 'lots:write' },
        schema: {
          tags: ['Lots'],
          summary: 'Register a production lot: serialises and signs every unit (manufacturers)',
          ...secured,
          body: z.object({
            productId: z.uuid(),
            lot: lotOrSerial,
            quantity: z.number().int().min(1),
            manufacturedOn: z.iso.date(),
            expiresOn: z.iso.date().nullable().optional(),
            facility: displayName(120),
            originCountry: countryCode,
            targetMarket: countryCode.nullable().optional(),
            serialPrefix: z
              .string()
              .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,9}$/, 'up to 10 letters, digits, ".", "_" or "-"')
              .optional(),
            attributes: attributes.optional(),
            location: z
              .object({
                lat: z.number().min(-90).max(90).optional(),
                lng: z.number().min(-180).max(180).optional(),
              })
              .optional(),
          }),
        },
      },
      async (request, reply) => {
        const lot = await services.lots.create(actorOf(request), request.body);
        reply.code(201);
        return lot;
      },
    );

    app.get(
      '/v1/lots/:id',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Lots'],
          summary: 'Lot detail: custody, status counts and full event history',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.lots.get(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/lots/:id/items',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Lots'],
          summary: 'Serialised units of a lot',
          ...secured,
          params: idParams,
          querystring: pagination.extend({
            status: itemStatus.optional(),
            heldByMe: z.enum(['true', 'false']).optional(),
          }),
        },
      },
      async (request) =>
        services.lots.items(actorOf(request), request.params.id, {
          ...request.query,
          heldByMe: request.query.heldByMe === 'true',
        }),
    );

    app.get(
      '/v1/lots/:id/labels',
      {
        config: { apiKeyScope: 'labels:read' },
        schema: {
          tags: ['Lots'],
          summary:
            'Printable labels: signed GS1 Digital Link QR codes and scratch-off PINs (manufacturer only)',
          ...secured,
          params: idParams,
          querystring: pagination,
        },
      },
      async (request) => services.lots.labels(actorOf(request), request.params.id, request.query),
    );

    app.post(
      '/v1/lots/:id/events',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags: ['Lots'],
          summary: 'Record a supply chain event (ship, receive, store, inspect, sell, decommission)',
          ...secured,
          params: idParams,
          body: z.object({
            type: eventType,
            recipientOrgId: z.uuid().optional(),
            serials: z.array(lotOrSerial).min(1).max(5000).optional(),
            occurredAt: z.iso.datetime({ offset: true }).optional(),
            location: location.optional(),
            data: eventData.optional(),
          }),
        },
      },
      async (request, reply) => {
        const event = await services.custody.record(actorOf(request), request.params.id, request.body);
        reply.code(201);
        return event;
      },
    );

    app.post(
      '/v1/lots/:id/recall',
      {
        config: { apiKeyScope: 'recalls:write' },
        schema: {
          tags: ['Lots'],
          summary: 'Recall a lot (its manufacturer or a regulator); published on-chain when enabled',
          ...secured,
          params: idParams,
          body: z.object({
            reason: z.string().trim().min(5).max(500),
            severity: z.enum(RECALL_SEVERITIES).optional(),
            action: z.string().trim().max(500).optional(),
            noticeUrl: webUrl.optional(),
          }),
        },
      },
      async (request) => services.lots.recall(actorOf(request), request.params.id, request.body),
    );

    app.get(
      '/v1/lots/:id/integrity',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Lots'],
          summary: 'Audit the lot ledger: hashes, chain links, signatures, Merkle proofs and on-chain roots',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.lots.integrity(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/lots/:id/epcis',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Lots'],
          summary: 'Export the lot history as a GS1 EPCIS 2.0 JSON-LD document',
          ...secured,
          params: idParams,
        },
      },
      async (request, reply) => {
        const document = await services.lots.epcis(actorOf(request), request.params.id);
        reply.type('application/ld+json');
        return document;
      },
    );
  };
