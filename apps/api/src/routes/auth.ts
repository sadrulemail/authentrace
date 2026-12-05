import { ORG_TYPES } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { forbidden } from '../lib/errors.js';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { countryCode, secured } from './schemas.js';

export const authRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      '/v1/auth/login',
      {
        config: { rateLimit: { max: services.config.rateLimit.login, timeWindow: '1 minute' } },
        schema: {
          tags: ['Auth'],
          summary: 'Sign in and receive a bearer token',
          body: z.object({ email: z.email(), password: z.string().min(1).max(200) }),
        },
      },
      async (request) => {
        const user = await services.users.authenticate(request.body.email, request.body.password);
        const token = await app.jwt.sign({
          sub: user.id,
          org: user.organization.id,
          orgType: user.organization.type,
          role: user.role,
        });
        return { token, user };
      },
    );

    app.get(
      '/v1/auth/me',
      {
        onRequest: [app.authenticate],
        schema: { tags: ['Auth'], summary: 'The signed-in user', ...secured },
      },
      async (request) => services.users.get(actorOf(request).userId),
    );

    app.get(
      '/v1/organizations',
      {
        onRequest: [app.authenticate],
        schema: {
          tags: ['Organizations'],
          summary: 'Partner directory (for choosing shipment recipients)',
          ...secured,
        },
      },
      async () => services.organizations.list(),
    );

    app.post(
      '/v1/organizations',
      {
        onRequest: [app.authenticate],
        schema: {
          tags: ['Organizations'],
          summary: 'Onboard a partner organisation with its first admin (platform administrators only)',
          ...secured,
          body: z.object({
            name: z.string().min(2).max(120),
            type: z.enum(ORG_TYPES).exclude(['platform']),
            country: countryCode,
            gs1CompanyPrefix: z
              .string()
              .regex(/^\d{6,12}$/)
              .optional(),
            admin: z.object({
              name: z.string().min(2).max(120),
              email: z.email(),
              password: z.string().min(10).max(200),
            }),
          }),
        },
      },
      async (request, reply) => {
        const actor = actorOf(request);
        if (actor.orgType !== 'platform' || actor.role !== 'admin') {
          throw forbidden('Only platform administrators can onboard partner organisations.');
        }
        const { admin, ...organization } = request.body;
        const created = await services.db.transaction(async (tx) => {
          const org = await services.organizations.create(organization, tx);
          await services.users.create({ ...admin, orgId: org.id, role: 'admin' }, tx);
          return org;
        });
        reply.code(201);
        return created;
      },
    );

    app.get(
      '/v1/public/organizations/:id',
      {
        schema: {
          tags: ['Public'],
          summary: "An organisation's public signing key, for verifying its signatures independently",
          params: z.object({ id: z.uuid() }),
        },
      },
      async (request) => {
        const { id, name, type, country, publicKey, fingerprint } = await services.organizations.get(
          request.params.id,
        );
        return { id, name, type, country, publicKey, fingerprint, algorithm: 'Ed25519' };
      },
    );
  };
