import { randomUUID } from 'node:crypto';
import { EMAIL_TOPICS, ORG_TYPES } from '@authentrace/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { PASSWORD_MIN_LENGTH, type SessionGrant } from '../services/users.js';
import { countryCode, displayName, secured } from './schemas.js';

export const password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(200);
const code = z.string().min(6).max(20);

export const authRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const limited = { rateLimit: { max: services.config.rateLimit.login, timeWindow: '1 minute' } };

    /** A new session token for the user: its own id, and the user's current session version. */
    async function issue({ user, sessionVersion }: SessionGrant) {
      const token = await app.jwt.sign({
        sub: user.id,
        org: user.organization.id,
        orgType: user.organization.type,
        role: user.role,
        ver: sessionVersion,
        jti: randomUUID(),
      });
      return { mfaRequired: false as const, token, user };
    }

    app.post(
      '/v1/auth/login',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Sign in. Returns a session, or a challenge when the account uses two-factor sign-in.',
          body: z.object({ email: z.email(), password: z.string().min(1).max(200) }),
        },
      },
      async (request) => {
        const result = await services.users.login(request.body.email, request.body.password, {
          ip: request.ip,
        });
        if (result.kind === 'mfa') return { mfaRequired: true as const, challenge: result.challenge };
        return issue(result);
      },
    );

    app.post(
      '/v1/auth/login/mfa',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Second sign-in step: a code from the authenticator app, or a recovery code',
          body: z.object({ challenge: z.string().min(1).max(500), code }),
        },
      },
      async (request) =>
        issue(
          await services.users.completeMfa(request.body.challenge, request.body.code, { ip: request.ip }),
        ),
    );

    app.get(
      '/v1/auth/me',
      {
        onRequest: [app.authenticate],
        config: { allowPendingPasswordChange: true },
        schema: { tags: ['Auth'], summary: 'The signed-in user', ...secured },
      },
      async (request) => services.users.get(actorOf(request).userId),
    );

    app.patch(
      '/v1/auth/me',
      {
        onRequest: [app.authenticate],
        schema: {
          tags: ['Auth'],
          summary: 'Choose which platform events you get by email',
          ...secured,
          body: z.object({ emailTopics: z.array(z.enum(EMAIL_TOPICS)).max(EMAIL_TOPICS.length) }),
        },
      },
      async (request) => services.users.setEmailTopics(actorOf(request), request.body.emailTopics),
    );

    app.post(
      '/v1/auth/password-reset',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Email a link for choosing a new password. The answer is the same for unknown addresses.',
          body: z.object({ email: z.email() }),
        },
      },
      async (request, reply) => {
        if (!services.emails.enabled) {
          throw new AppError(
            503,
            'EMAIL_UNAVAILABLE',
            "This platform sends no email. Ask your organisation's administrator for a temporary password.",
          );
        }
        // Not awaited: how long it takes would tell whether the address has an account.
        services.users
          .requestPasswordReset(request.body.email, { ip: request.ip })
          .catch((error: unknown) => request.log.error({ err: error }, 'Password reset request failed'));
        reply.code(202);
        return { accepted: true };
      },
    );

    app.post(
      '/v1/auth/password-reset/confirm',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Choose a new password with an emailed link. Ends every session; sign in afterwards.',
          body: z.object({ token: z.string().min(1).max(1000), password }),
        },
      },
      async (request, reply) => {
        await services.users.resetPassword(request.body.token, request.body.password, { ip: request.ip });
        return reply.code(204).send();
      },
    );

    app.post(
      '/v1/auth/password',
      {
        onRequest: [app.authenticate],
        config: { ...limited, allowPendingPasswordChange: true },
        schema: {
          tags: ['Auth'],
          summary: 'Change your password. Ends your other sessions and returns a new token.',
          ...secured,
          body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: password }),
        },
      },
      async (request) =>
        issue(
          await services.users.changePassword(
            actorOf(request),
            request.body.currentPassword,
            request.body.newPassword,
            { ip: request.ip },
          ),
        ),
    );

    app.post(
      '/v1/auth/logout',
      {
        onRequest: [app.authenticate],
        config: { allowPendingPasswordChange: true },
        schema: {
          tags: ['Auth'],
          summary: 'Sign out: this session token is refused from now on (your other sessions stay)',
          ...secured,
        },
      },
      async (request, reply) => {
        const { jti, exp } = request.user;
        if (!jti || !exp) throw unauthorized('Your session has ended. Sign in again.');
        await services.users.signOut(actorOf(request), { id: jti, expiresAt: exp }, { ip: request.ip });
        reply.code(204);
      },
    );

    app.post(
      '/v1/auth/sessions/revoke',
      {
        onRequest: [app.authenticate],
        schema: {
          tags: ['Auth'],
          summary: 'Sign out everywhere else: ends every other session and returns a new token',
          ...secured,
        },
      },
      async (request) => issue(await services.users.revokeSessions(actorOf(request), { ip: request.ip })),
    );

    app.post(
      '/v1/auth/mfa/setup',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Start turning on two-factor sign-in: returns a secret and its QR code',
          ...secured,
          body: z.object({ password: z.string().min(1).max(200) }),
        },
      },
      async (request) => services.users.startMfaSetup(actorOf(request), request.body.password),
    );

    app.post(
      '/v1/auth/mfa/enable',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Confirm two-factor sign-in with a first code. Returns single-use recovery codes once.',
          ...secured,
          body: z.object({ code }),
        },
      },
      async (request) => {
        const result = await services.users.enableMfa(actorOf(request), request.body.code, {
          ip: request.ip,
        });
        return { ...(await issue(result)), recoveryCodes: result.recoveryCodes };
      },
    );

    app.post(
      '/v1/auth/mfa/disable',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Turn off two-factor sign-in (password and a current code required)',
          ...secured,
          body: z.object({ password: z.string().min(1).max(200), code }),
        },
      },
      async (request) =>
        issue(
          await services.users.disableMfa(actorOf(request), request.body.password, request.body.code, {
            ip: request.ip,
          }),
        ),
    );

    app.post(
      '/v1/auth/mfa/recovery-codes',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Replace your recovery codes (a current code required); the old ones stop working',
          ...secured,
          body: z.object({ code }),
        },
      },
      async (request) =>
        services.users.regenerateRecoveryCodes(actorOf(request), request.body.code, { ip: request.ip }),
    );

    app.get(
      '/v1/organizations',
      {
        config: { apiKeyScope: 'read' },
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
            name: displayName(120),
            type: z.enum(ORG_TYPES).exclude(['platform']),
            country: countryCode,
            gs1CompanyPrefix: z
              .string()
              .regex(/^\d{6,12}$/)
              .optional(),
            admin: z.object({
              name: displayName(120),
              email: z.email(),
              password,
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
          const user = await services.users.create(
            { ...admin, orgId: org.id, role: 'admin', mustChangePassword: true },
            tx,
          );
          await services.audit.record(
            {
              orgId: org.id,
              userId: actor.userId,
              action: 'user_created',
              targetUserId: user.id,
              details: { role: 'admin', onboarding: true },
              ip: request.ip,
            },
            tx,
          );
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
