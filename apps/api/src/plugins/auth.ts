import type { OrgType } from '@authentrace/core';
import fjwt from '@fastify/jwt';
import type { FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Actor, UserRole } from '../domain.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export interface TokenClaims {
  sub: string;
  org: string;
  orgType: OrgType;
  role: UserRole;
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
}

export const authPlugin = fp<{ secret: string; ttl: string }>(async (app, options) => {
  await app.register(fjwt, { secret: options.secret, sign: { expiresIn: options.ttl } });
  app.decorate('authenticate', async (request: FastifyRequest) => {
    try {
      await request.jwtVerify();
    } catch {
      throw unauthorized('Your session is missing or has expired. Sign in again.');
    }
  });
});

export function actorOf(request: FastifyRequest): Actor {
  const { sub, org, orgType, role } = request.user;
  return { userId: sub, orgId: org, orgType, role };
}

export function requireOrgType(actor: Actor, ...types: OrgType[]): void {
  if (!types.includes(actor.orgType)) throw forbidden();
}
