import type { ApiKeyScope, OrgType } from '@authentrace/core';
import fjwt from '@fastify/jwt';
import type { FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Actor, UserRole } from '../domain.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { ApiKeyService, type ApiKeyPrincipal } from '../services/api-keys.js';
import type { SessionState } from '../services/users.js';

export interface TokenClaims {
  sub: string;
  org: string;
  orgType: OrgType;
  role: UserRole;
  /** The user's session version when the token was issued; a newer version ends the session. */
  ver: number;
  /** The token's own id (a UUID): signing out lists it as revoked. Absent for API keys. */
  jti?: string;
  /** Expiry (seconds since the epoch), set by the JWT library when the token is signed. */
  exp?: number;
  /** Set when the request was made with an API key (its id); the key acts for its creator. */
  apiKey?: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenClaims;
    user: TokenClaims;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    /** onRequest hook: rejects requests without a valid bearer token. */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
  interface FastifyContextConfig {
    /** Reachable while the user still has to replace a temporary password. */
    allowPendingPasswordChange?: boolean;
    /**
     * The scope an API key needs to call this route. Routes without one are closed to API keys:
     * account, team and integration settings are for people only.
     */
    apiKeyScope?: ApiKeyScope;
  }
}

export interface AuthPluginOptions {
  secret: string;
  ttl: string;
  /** Looks up the live state of a user's account, and of the token used, on every request. */
  sessions: { sessionState(userId: string, tokenId: string): Promise<SessionState | null> };
  /** Resolves organisation API keys (`atk_…`). */
  apiKeys: { authenticate(key: string): Promise<ApiKeyPrincipal | null> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token.trim() : null;
}

/**
 * Bearer-token authentication. Tokens are short JWTs, but every request also checks the account
 * itself and the token's id, so signing out, deactivating a user, resetting their password or
 * "sign out everywhere" takes effect at once, and a role change applies to the very next request.
 *
 * Organisation API keys use the same header. They only reach routes that declare an
 * `apiKeyScope`, and only when the key holds that scope.
 */
export const authPlugin = fp<AuthPluginOptions>(async (app, options) => {
  await app.register(fjwt, { secret: options.secret, sign: { expiresIn: options.ttl } });
  app.decorate('authenticate', async (request: FastifyRequest) => {
    const token = bearerToken(request);
    if (token && ApiKeyService.isApiKey(token)) {
      const key = await options.apiKeys.authenticate(token);
      if (!key) throw unauthorized('This API key is not valid, has expired or was revoked.');
      const scope = request.routeOptions.config.apiKeyScope;
      if (!scope) {
        throw new AppError(403, 'API_KEY_NOT_ALLOWED', 'API keys cannot use this endpoint. Sign in instead.');
      }
      if (!key.scopes.includes(scope)) {
        throw new AppError(403, 'INSUFFICIENT_SCOPE', `This API key does not have the "${scope}" scope.`);
      }
      request.user = {
        sub: key.userId,
        org: key.orgId,
        orgType: key.orgType,
        role: key.role,
        ver: 0,
        apiKey: key.keyId,
      };
      return;
    }
    try {
      await request.jwtVerify();
    } catch {
      throw unauthorized('Your session is missing or has expired. Sign in again.');
    }
    const claims = request.user;
    // Tokens from before session versions or token ids existed cannot be ended, so they are refused.
    const current = typeof claims.ver === 'number' && typeof claims.jti === 'string' && UUID.test(claims.jti);
    const state = current ? await options.sessions.sessionState(claims.sub, claims.jti!) : null;
    if (!state || !state.active || state.revoked || state.version !== claims.ver) {
      throw unauthorized('Your session has ended. Sign in again.');
    }
    request.user = { ...claims, role: state.role };
    if (state.mustChangePassword && !request.routeOptions.config.allowPendingPasswordChange) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose a new password to continue.');
    }
  });
});

export function actorOf(request: FastifyRequest): Actor {
  const { sub, org, orgType, role, apiKey } = request.user;
  return { userId: sub, orgId: org, orgType, role, ...(apiKey ? { viaApiKey: true } : {}) };
}

export function requireOrgType(actor: Actor, ...types: OrgType[]): void {
  if (!types.includes(actor.orgType)) throw forbidden();
}
