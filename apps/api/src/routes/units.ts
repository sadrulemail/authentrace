import { NOTICE_KINDS } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { eventData, idParams, location, lotOrSerial, secured, webUrl } from './schemas.js';

const unitParams = z.object({
  gtin: z.string().regex(/^\d{8,14}$/),
  lot: lotOrSerial,
  serial: lotOrSerial,
});

/**
 * Portal endpoints for single units and their after-sale life: unit lookup, repair and
 * recycling records, secure NFC tags and public notices about products.
 */
export const unitRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);

    app.get(
      '/v1/units/:gtin/:lot/:serial',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Units'],
          summary:
            'Look a unit up by its code: holder, journey, ownership, NFC tag, scans. Repair and recycling partners ' +
            'see sold units and the units they worked on.',
          ...secured,
          params: unitParams,
        },
      },
      async (request) => services.units.lookup(actorOf(request), request.params),
    );

    app.post(
      '/v1/units/:gtin/:lot/:serial/events',
      {
        config: { apiKeyScope: 'events:write' },
        schema: {
          tags: ['Units'],
          summary:
            'Record after-sale work on a sold unit: a repair (describe it in data.work) or its recycling at end of life',
          ...secured,
          params: unitParams,
          body: z.object({
            type: z.enum(['repaired', 'recycled']),
            occurredAt: z.iso.datetime({ offset: true }).optional(),
            location: location.optional(),
            data: eventData.optional(),
          }),
        },
      },
      async (request, reply) => {
        const unit = await services.units.recordService(actorOf(request), request.params, request.body);
        reply.code(201);
        return unit;
      },
    );

    // ------------------------------------------------------------------ secure NFC tags

    app.get(
      '/v1/lots/:id/nfc-tags',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['NFC tags'],
          summary:
            'The secure NFC tags (NTAG 424 DNA) paired with units of a lot, with their last tap counters',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.nfc.list(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/lots/:id/nfc-tags',
      {
        config: { apiKeyScope: 'lots:write' },
        schema: {
          tags: ['NFC tags'],
          summary:
            'Pair tags with units by their 7-byte UID (the lot’s manufacturer). Re-pairing replaces a tag.',
          ...secured,
          params: idParams,
          body: z.object({
            tags: z
              .array(z.object({ serial: lotOrSerial, uid: z.string().min(14).max(30) }))
              .min(1)
              .max(5000),
          }),
        },
      },
      async (request) =>
        services.nfc.pair(actorOf(request), request.params.id, request.body.tags, request.ip),
    );

    app.get(
      '/v1/lots/:id/nfc-tags/encoding',
      {
        config: { apiKeyScope: 'labels:read' },
        schema: {
          tags: ['NFC tags'],
          summary:
            'Tag encoding data for the paired tags: SDM URL template, mirror offsets and per-tag AES keys. ' +
            'Secret: every download is in the security log.',
          ...secured,
          params: idParams,
          querystring: z.object({ format: z.enum(['json', 'csv']).default('json') }),
        },
      },
      async (request, reply) => {
        const rows = await services.nfc.encoding(actorOf(request), request.params.id, request.ip);
        reply.header('Cache-Control', 'no-store');
        if (request.query.format === 'json') return rows;
        const header = 'serial,uid,url,picc_data_offset,cmac_offset,meta_read_key,file_read_key';
        const lines = rows.map((row) =>
          [
            row.serial,
            row.uid,
            row.url,
            row.piccDataOffset,
            row.cmacOffset,
            row.metaReadKey,
            row.fileReadKey,
          ].join(','),
        );
        reply.type('text/csv; charset=utf-8');
        reply.header('Content-Disposition', 'attachment; filename="nfc-encoding.csv"');
        return [header, ...lines].join('\r\n') + '\r\n';
      },
    );

    // ------------------------------------------------------------------ product notices

    app.get(
      '/v1/products/:id/notices',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags: ['Products'],
          summary: 'Counterfeit warnings and safety notices about a product, withdrawn ones included',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.notices.listForProduct(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/products/:id/notices',
      {
        config: { apiKeyScope: 'recalls:write' },
        schema: {
          tags: ['Products'],
          summary:
            'Publish a counterfeit warning or safety notice: shown on every scan of the product and on the public ' +
            'alerts page (its manufacturer or a regulator)',
          ...secured,
          params: idParams,
          body: z.object({
            kind: z.enum(NOTICE_KINDS),
            title: z.string().trim().min(5).max(120),
            body: z.string().trim().min(10).max(2000),
            url: webUrl.optional(),
          }),
        },
      },
      async (request, reply) => {
        const notice = await services.notices.create(actorOf(request), request.params.id, request.body);
        reply.code(201);
        return notice;
      },
    );

    app.post(
      '/v1/notices/:id/withdraw',
      {
        config: { apiKeyScope: 'recalls:write' },
        schema: {
          tags: ['Products'],
          summary: 'Take a notice off the public pages (it stays on record)',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.notices.withdraw(actorOf(request), request.params.id),
    );
  };
