import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { ChainGateway } from './chain/index.js';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { AppError } from './lib/errors.js';
import type { Mailer } from './lib/mailer.js';
import { isPublicAddress } from './lib/outbound.js';
import { assertStorableText } from './lib/text.js';
import { API_VERSION } from './lib/version.js';
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { containerRoutes } from './routes/containers.js';
import { epcisRoutes } from './routes/epcis.js';
import { exportRoutes } from './routes/exports.js';
import { integrationRoutes } from './routes/integrations.js';
import { lotRoutes } from './routes/lots.js';
import { ownerRoutes } from './routes/owners.js';
import { publicRoutes } from './routes/public.js';
import { reportRoutes } from './routes/reports.js';
import { resolverRoutes } from './routes/resolver.js';
import { shipmentRoutes } from './routes/shipments.js';
import { teamRoutes } from './routes/team.js';
import { unitRoutes } from './routes/units.js';
import { createServices } from './services/index.js';

export interface BuildAppOptions {
  config: Config;
  db: Database;
  chain: ChainGateway;
  logger?: FastifyServerOptions['logger'];
  /** Replaces the SMTP server in the configuration, for tests. */
  mailer?: Mailer | undefined;
}

/**
 * Fastify's `trustProxy` for a number of proxies. Fastify ignores a bare count, because a client
 * that reaches the API directly could add as many entries as it takes. So the nearest proxy must
 * also connect from a private address, as a proxy on the same network does; one that connects from
 * a public address has to be named in TRUST_PROXY.
 */
function trustedProxies(setting: Config['trustProxy']) {
  if (typeof setting !== 'number') return setting;
  return (address: string, hop: number) => hop < setting && (hop > 0 || !isPublicAddress(address));
}

export async function buildApp({ config, db, chain, logger = false, mailer }: BuildAppOptions) {
  const app = Fastify({
    logger,
    trustProxy: trustedProxies(config.trustProxy),
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const services = createServices({ config, db, chain, log: app.log, mailer });

  // The API serves JSON only; the CSP is relaxed so the Swagger UI at /docs can render.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['X-Total-Count', 'Link'],
  });
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'AuthenTrace API',
        version: API_VERSION,
        description:
          'Supply chain traceability and product authentication. Partners record signed, hash-chained custody events; ' +
          'consumers verify units through their QR codes; event batches are anchored on an EVM blockchain.',
      },
      servers: [{ url: config.publicApiUrl }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT or API key',
            description:
              'A session token from POST /v1/auth/login, or an organisation API key (atk_…) for the endpoints ' +
              'that accept one: each lists the scope it needs.',
          },
        },
      },
      tags: [
        {
          name: 'Public',
          description: 'No authentication: verification, safety alerts and independent audit',
        },
        {
          name: 'Ownership',
          description:
            'No authentication: consumers register, transfer and report units with their owner key',
        },
        { name: 'Auth', description: 'Sign-in, two-factor authentication and your own account' },
        { name: 'Team', description: "Your organisation's users and security log" },
        {
          name: 'Integrations',
          description: 'API keys and webhooks (Standard Webhooks signatures) for your own systems',
        },
        { name: 'Organizations', description: 'Supply chain partners' },
        { name: 'Products', description: 'Product catalogue (GTIN)' },
        { name: 'Lots', description: 'Production lots, serialised units, custody events, recalls' },
        { name: 'Units', description: 'One unit by its code: journey, ownership, repairs and recycling' },
        { name: 'NFC tags', description: 'Secure NFC tags (NTAG 424 DNA) with tap-unique codes' },
        {
          name: 'Cases and pallets',
          description: 'Logistic units with an SSCC: pack, ship, receive and unpack units together',
        },
        { name: 'Insights', description: 'Dashboard and counterfeit alerts' },
        { name: 'Reports', description: 'Problems consumers report from the verification page' },
        { name: 'Resolver', description: 'GS1 Digital Link resolver: linksets and link-type redirects' },
        { name: 'Anchors', description: 'Blockchain anchoring' },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await app.register(authPlugin, {
    secret: config.auth.jwtSecret,
    ttl: config.auth.jwtTtl,
    sessions: services.users,
    apiKeys: services.apiKeys,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some fields are missing or invalid.',
          details: error.validation.map((issue) => ({
            field: issue.instancePath.replace(/^\//, '').replaceAll('/', '.') || error.validationContext,
            message: issue.message,
          })),
        },
      });
    }
    if (error.statusCode === 429) {
      return reply
        .status(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.' } });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply
        .status(error.statusCode)
        .send({ error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply
      .status(500)
      .send({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } });
  });
  app.setNotFoundHandler((request, reply) =>
    reply
      .status(404)
      .send({ error: { code: 'NOT_FOUND', message: `No route for ${request.method} ${request.url}` } }),
  );

  app.addHook('preValidation', async (request) =>
    assertStorableText(request.body, request.query, request.params),
  );

  // Every route that accepts API keys documents the scope it needs.
  app.addHook('onRoute', (route) => {
    const scope = route.config?.apiKeyScope;
    if (!scope || !route.schema) return;
    const note = `API keys need the \`${scope}\` scope.`;
    const schema = route.schema as { description?: string };
    schema.description = schema.description ? `${schema.description}\n\n${note}` : note;
  });

  await app.register(authRoutes(services));
  await app.register(teamRoutes(services));
  await app.register(integrationRoutes(services));
  await app.register(lotRoutes(services));
  await app.register(unitRoutes(services));
  await app.register(containerRoutes(services));
  await app.register(shipmentRoutes(services));
  await app.register(epcisRoutes(services));
  await app.register(exportRoutes(services));
  await app.register(publicRoutes(services));
  await app.register(ownerRoutes(services));
  await app.register(reportRoutes(services));
  await app.register(resolverRoutes(services));

  return { app, services };
}
