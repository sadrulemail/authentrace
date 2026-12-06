import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { USER_ROLES } from '../domain.js';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { password } from './auth.js';
import { idParams, pagination, secured } from './schemas.js';

const role = z.enum(USER_ROLES);

/** Each organisation's administrators manage their own team and read its security log. */
export const teamRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);

    app.get(
      '/v1/users',
      {
        schema: {
          tags: ['Team'],
          summary: "Your organisation's users (platform administrators may pass orgId)",
          ...secured,
          querystring: z.object({ orgId: z.uuid().optional() }),
        },
      },
      async (request) => services.users.listMembers(actorOf(request), request.query.orgId),
    );

    app.post(
      '/v1/users',
      {
        schema: {
          tags: ['Team'],
          summary: 'Add a user with a temporary password they must change at first sign-in (administrators)',
          ...secured,
          body: z.object({
            name: z.string().min(2).max(120),
            email: z.email(),
            role,
            password,
            orgId: z.uuid().optional(),
          }),
        },
      },
      async (request, reply) => {
        const member = await services.users.createMember(actorOf(request), request.body, { ip: request.ip });
        reply.code(201);
        return member;
      },
    );

    app.patch(
      '/v1/users/:id',
      {
        schema: {
          tags: ['Team'],
          summary: "Change a user's name or role, or deactivate them (administrators)",
          ...secured,
          params: idParams,
          body: z
            .object({ name: z.string().min(2).max(120), role, active: z.boolean() })
            .partial()
            .refine((patch) => Object.keys(patch).length > 0, 'nothing to change'),
        },
      },
      async (request) =>
        services.users.updateMember(actorOf(request), request.params.id, request.body, { ip: request.ip }),
    );

    app.post(
      '/v1/users/:id/reset-password',
      {
        schema: {
          tags: ['Team'],
          summary:
            "Set a temporary password, end the user's sessions and optionally remove their second factor",
          ...secured,
          params: idParams,
          body: z.object({ password, resetMfa: z.boolean().optional() }),
        },
      },
      async (request) =>
        services.users.resetMemberPassword(actorOf(request), request.params.id, request.body, {
          ip: request.ip,
        }),
    );

    app.get(
      '/v1/audit',
      {
        schema: {
          tags: ['Team'],
          summary: "Your organisation's security log: sign-ins, second factors, team and integration changes",
          ...secured,
          querystring: pagination,
        },
      },
      async (request) => services.audit.list(actorOf(request), request.query),
    );
  };
