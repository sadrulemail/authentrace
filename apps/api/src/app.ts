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
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { lotRoutes } from './routes/lots.js';
import { publicRoutes } from './routes/public.js';
import { createServices } from './services/index.js';

export interface BuildAppOptions {
  config: Config;
  db: Database;
  chain: ChainGateway;
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp({ config, db, chain, logger = false }: BuildAppOptions) {
  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const services = createServices({ config, db, chain, log: app.log });

  // The API serves JSON only; the CSP is relaxed so the Swagger UI at /docs can render.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'AuthenTrace API',
        version: '1.0.0',
        description:
          'Supply chain traceability and product authentication. Partners record signed, hash-chained custody events; ' +
          'consumers verify units through their QR codes; event batches are anchored on an EVM blockchain.',
      },
      servers: [{ url: config.publicApiUrl }],
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
      tags: [
        { name: 'Public', description: 'No authentication: verification and independent audit' },
        { name: 'Auth', description: 'Sign-in' },
        { name: 'Organizations', description: 'Supply chain partners' },
        { name: 'Products', description: 'Product catalogue (GTIN)' },
        { name: 'Lots', description: 'Production lots, serialised units, custody events, recalls' },
        { name: 'Insights', description: 'Dashboard and counterfeit alerts' },
        { name: 'Anchors', description: 'Blockchain anchoring' },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await app.register(authPlugin, { secret: config.auth.jwtSecret, ttl: config.auth.jwtTtl });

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

  await app.register(authRoutes(services));
  await app.register(lotRoutes(services));
  await app.register(publicRoutes(services));

  return { app, services };
}
