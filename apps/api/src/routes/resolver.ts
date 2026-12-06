import { parseLinkType } from '@authentrace/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { notFound } from '../lib/errors.js';
import type { Services } from '../services/index.js';
import { LINKSET_CONTEXT, ResolverService, type Identity } from '../services/resolver.js';

const LINKSET_TYPE = 'application/linkset+json';
const CONTEXT_LINK = `<${LINKSET_CONTEXT}>; rel="http://www.w3.org/ns/json-ld#context"; type="application/ld+json"`;

const querystring = z
  .object({
    linkType: z
      .string()
      .max(200)
      .optional()
      .describe('`linkset` (or the older `all`) for every link, or a link type such as `gs1:epil`'),
  })
  .catchall(z.unknown());

/** Whether the client asked for the linkset itself rather than to be redirected. */
function wantsLinkset(linkType: string | undefined, accept: string): boolean {
  if (linkType === 'linkset' || linkType === 'all') return true;
  return linkType === undefined && /application\/(linkset\+)?json/i.test(accept);
}

/**
 * GS1-Conformant resolver for GTIN-based Digital Link URIs (`/01/{gtin}[/10/{lot}[/21/{serial}]]`).
 * Browsers asking for a unit's page are served the verification app by the web server; this
 * answers linkset requests, `linkType` redirects, and any client that reaches the API directly.
 */
export const resolverRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    async function handle(request: FastifyRequest, reply: FastifyReply, identity: Identity) {
      const query = request.query as { linkType?: string } & Record<string, unknown>;
      const accept = request.headers.accept ?? '';
      // Any web page or app may read a public resolver.
      reply.header('access-control-allow-origin', '*');
      reply.header('access-control-expose-headers', 'Link, Location');
      reply.header('vary', 'Accept, Accept-Language');

      const resolution = await services.resolver.resolve(identity);
      const linkset = ResolverService.linkset(resolution);
      const sendLinkset = (status: number) => {
        reply.header('link', CONTEXT_LINK);
        reply.code(status);
        reply.type(
          /application\/json/i.test(accept) && !/linkset/i.test(accept) ? 'application/json' : LINKSET_TYPE,
        );
        return linkset;
      };

      if (wantsLinkset(query.linkType, accept)) {
        if (!resolution.known) throw notFound(`Product with GTIN ${identity.gtin}`);
        return sendLinkset(200);
      }

      if (query.linkType === undefined) {
        // Unregistered codes still go to the verification page: it tells the shopper the code is not genuine.
        const fallback = resolution.links.find((link) => link.type === 'defaultLink')!;
        return reply.redirect(ResolverService.target(fallback, query), 307);
      }

      const type = parseLinkType(query.linkType);
      const candidates = type ? resolution.links.filter((link) => link.type === type) : [];
      if (candidates.length === 0) {
        // GS1 resolver standard 1.2: a link type that is not available is a 404, with the linkset to choose from.
        return sendLinkset(404);
      }
      const chosen = ResolverService.choose(candidates, request.headers['accept-language']);
      if (!chosen) return sendLinkset(300);
      return reply.redirect(ResolverService.target(chosen, query), 307);
    }

    const tags = ['Resolver'];
    const description =
      'Redirects to the default link (a unit’s verification page), to a requested `linkType`, or returns the ' +
      'RFC 9264 linkset (`?linkType=linkset` or `Accept: application/linkset+json`).';

    app.get(
      '/01/:gtin',
      {
        schema: {
          tags,
          summary: 'Resolve a GTIN (GS1 Digital Link)',
          description,
          params: z.object({ gtin: z.string().max(20) }),
          querystring,
        },
      },
      async (request, reply) => handle(request, reply, { gtin: request.params.gtin }),
    );

    app.get(
      '/01/:gtin/10/:lot',
      {
        schema: {
          tags,
          summary: 'Resolve a GTIN and lot (GS1 Digital Link)',
          description,
          params: z.object({ gtin: z.string().max(20), lot: z.string().max(64) }),
          querystring,
        },
      },
      async (request, reply) => handle(request, reply, request.params),
    );

    app.get(
      '/01/:gtin/10/:lot/21/:serial',
      {
        schema: {
          tags,
          summary: 'Resolve a serialised unit (GS1 Digital Link)',
          description,
          params: z.object({ gtin: z.string().max(20), lot: z.string().max(64), serial: z.string().max(64) }),
          querystring,
        },
      },
      async (request, reply) => handle(request, reply, request.params),
    );

    app.get(
      '/.well-known/gs1resolver',
      { schema: { tags, summary: 'GS1 resolver description file' } },
      async (_request, reply) => {
        reply.header('access-control-allow-origin', '*');
        return services.resolver.description();
      },
    );
  };
