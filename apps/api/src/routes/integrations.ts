import { API_KEY_SCOPES, WEBHOOK_EVENTS } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { idParams, secured, webUrl } from './schemas.js';

const scopes = z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length);
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);
const description = z.string().trim().max(200);

/**
 * Integration settings: organisation API keys and webhook endpoints. Administrators only, and
 * never reachable with an API key (no route here declares an `apiKeyScope`).
 */
export const integrationRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['Integrations'];

    app.get(
      '/v1/api-keys',
      { schema: { tags, summary: "Your organisation's API keys (administrators)", ...secured } },
      async (request) => services.apiKeys.list(actorOf(request)),
    );

    app.post(
      '/v1/api-keys',
      {
        schema: {
          tags,
          summary: 'Create an API key. The key is returned once and cannot be shown again (administrators)',
          ...secured,
          body: z.object({
            name: z.string().trim().min(2).max(80),
            scopes,
            expiresInDays: z.number().int().min(1).max(730).optional(),
          }),
        },
      },
      async (request, reply) => {
        const created = await services.apiKeys.create(actorOf(request), request.body, { ip: request.ip });
        reply.code(201);
        return created;
      },
    );

    app.delete(
      '/v1/api-keys/:id',
      {
        schema: { tags, summary: 'Revoke an API key at once (administrators)', ...secured, params: idParams },
      },
      async (request) => services.apiKeys.revoke(actorOf(request), request.params.id, { ip: request.ip }),
    );

    app.get(
      '/v1/webhooks',
      { schema: { tags, summary: "Your organisation's webhook endpoints (administrators)", ...secured } },
      async (request) => services.webhooks.list(actorOf(request)),
    );

    app.post(
      '/v1/webhooks',
      {
        schema: {
          tags,
          summary:
            'Add a webhook endpoint. Returns its signing secret once (Standard Webhooks, whsec_…) (administrators)',
          ...secured,
          body: z.object({ url: webUrl, description: description.optional(), events }),
        },
      },
      async (request, reply) => {
        const created = await services.webhooks.create(actorOf(request), request.body, { ip: request.ip });
        reply.code(201);
        return created;
      },
    );

    app.patch(
      '/v1/webhooks/:id',
      {
        schema: {
          tags,
          summary:
            "Change an endpoint's URL, description or events, or enable or disable it (administrators)",
          ...secured,
          params: idParams,
          body: z
            .object({ url: webUrl, description: description.nullable(), events, active: z.boolean() })
            .partial()
            .refine((patch) => Object.keys(patch).length > 0, 'nothing to change'),
        },
      },
      async (request) =>
        services.webhooks.update(actorOf(request), request.params.id, request.body, { ip: request.ip }),
    );

    app.delete(
      '/v1/webhooks/:id',
      {
        schema: { tags, summary: 'Remove a webhook endpoint (administrators)', ...secured, params: idParams },
      },
      async (request, reply) => {
        await services.webhooks.remove(actorOf(request), request.params.id, { ip: request.ip });
        reply.code(204);
      },
    );

    app.post(
      '/v1/webhooks/:id/rotate-secret',
      {
        schema: {
          tags,
          summary:
            'Issue a new signing secret; the old one keeps signing alongside it for 24 hours (administrators)',
          ...secured,
          params: idParams,
        },
      },
      async (request) =>
        services.webhooks.rotateSecret(actorOf(request), request.params.id, { ip: request.ip }),
    );

    app.post(
      '/v1/webhooks/:id/test',
      {
        schema: {
          tags,
          summary: 'Send a webhook.test message now and see how the endpoint answered (administrators)',
          ...secured,
          params: idParams,
        },
      },
      async (request) => services.webhooks.test(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/webhooks/:id/deliveries',
      {
        schema: {
          tags,
          summary: 'Recent messages to an endpoint, with their payloads and outcomes (administrators)',
          ...secured,
          params: idParams,
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }),
        },
      },
      async (request) => services.webhooks.deliveries(actorOf(request), request.params.id, request.query),
    );

    app.post(
      '/v1/webhooks/:id/deliveries/:deliveryId/retry',
      {
        schema: {
          tags,
          summary: 'Send a delivered or failed message again, now (administrators)',
          ...secured,
          params: z.object({ id: z.uuid(), deliveryId: z.uuid() }),
        },
      },
      async (request) =>
        services.webhooks.redeliver(actorOf(request), request.params.id, request.params.deliveryId),
    );
  };
