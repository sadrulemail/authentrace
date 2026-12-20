import { cbvName, parseEpc, type EpcisItem } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { secured } from './schemas.js';

/** Documents list every serial number, so they outgrow the limit for ordinary requests. */
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_MATCHES = 100;

const time = z.iso.datetime({ offset: true }).optional();

/** A repeated parameter, or one with the values separated by `|`. */
const values = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : [value]).flatMap((part) => part.split('|')))
  .pipe(z.array(z.string().trim().min(1)).min(1).max(MAX_MATCHES));

const epcs = values.transform((uris, context): EpcisItem[] =>
  uris.flatMap((uri) => {
    const epc = parseEpc(uri);
    if (!epc) {
      context.addIssue({
        code: 'custom',
        message: `"${uri.slice(0, 100)}" is not the EPC of a unit or a case`,
      });
    }
    return epc ?? [];
  }),
);

/** EPCIS 2.0 (JSON-LD): record events from a partner's own system, and read them back. */
export const epcisRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);
    app.addContentTypeParser(
      'application/ld+json',
      { parseAs: 'string', bodyLimit: MAX_DOCUMENT_BYTES },
      app.getDefaultJsonParser('error', 'error'),
    );
    const tags = ['EPCIS'];

    app.post(
      '/v1/epcis/capture',
      {
        config: { apiKeyScope: 'events:write' },
        bodyLimit: MAX_DOCUMENT_BYTES,
        schema: {
          tags,
          summary: 'Record the events of an EPCIS 2.0 document: all of them, or none',
          ...secured,
          body: z.record(z.string(), z.unknown()),
        },
      },
      async (request, reply) => {
        const result = await services.epcis.capture(actorOf(request), request.body);
        reply.code(201);
        return result;
      },
    );

    app.get(
      '/v1/epcis/events',
      {
        config: { apiKeyScope: 'read' },
        schema: {
          tags,
          summary: 'Events of the lots you may see, as an EPCIS 2.0 query document, oldest record first',
          ...secured,
          querystring: z.object({
            GE_eventTime: time,
            LT_eventTime: time,
            GE_recordTime: time,
            LT_recordTime: time,
            EQ_bizStep: values.optional(),
            MATCH_epc: epcs.optional(),
            perPage: z.coerce.number().int().min(1).max(200).default(50),
            nextPageToken: z.coerce.number().int().min(0).optional(),
          }),
        },
      },
      async (request, reply) => {
        const { query } = request;
        const { document, next } = await services.epcis.query(actorOf(request), {
          from: query.GE_eventTime,
          to: query.LT_eventTime,
          recordedFrom: query.GE_recordTime,
          recordedTo: query.LT_recordTime,
          bizSteps: query.EQ_bizStep?.flatMap((step) => cbvName(step) ?? []),
          epcs: query.MATCH_epc,
          after: query.nextPageToken,
          limit: query.perPage,
        });
        if (next !== null) {
          const url = new URL(request.url, `${services.config.publicApiUrl}/`);
          url.searchParams.set('nextPageToken', String(next));
          reply.header('link', `<${url.href}>; rel="next"`);
        }
        reply.type('application/ld+json');
        return document;
      },
    );
  };
