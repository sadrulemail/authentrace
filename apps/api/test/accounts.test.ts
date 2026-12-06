import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode, totpStep } from '../src/lib/totp.js';
import { MAX_FAILED_LOGINS } from '../src/services/users.js';
import { createTestApp, type TestApp } from './helpers.js';

const PASSWORD = 'correct-horse-battery';
let t: TestApp;
let orgId: string;
let otherOrgId: string;
let adminToken: string;
let operatorId: string;

async function signIn(email: string, password = PASSWORD) {
  return t.request('POST', '/v1/auth/login', { body: { email, password } });
}

beforeAll(async () => {
  t = await createTestApp();
  const { organizations, users } = t.services;
  const org = await organizations.create({ name: 'Acme Pharma Ltd.', type: 'manufacturer', country: 'BD' });
  const other = await organizations.create({ name: 'Other Retail Ltd.', type: 'retailer', country: 'BD' });
  const platform = await organizations.create({ name: 'Operator', type: 'platform', country: 'BD' });
  orgId = org.id;
  otherOrgId = other.id;
  const add = (org: string, email: string, name: string, role: 'admin' | 'operator' | 'viewer') =>
    users.create({ orgId: org, email, name, role, password: PASSWORD });
  await add(orgId, 'admin@acme.test', 'Ada Admin', 'admin');
  operatorId = (await add(orgId, 'op@acme.test', 'Omar Operator', 'operator')).id;
  await add(orgId, 'locked@acme.test', 'Lou Locked', 'viewer');
  await add(orgId, 'mfa@acme.test', 'Mia Mfa', 'operator');
  await add(other.id, 'admin@other.test', 'Otto Other', 'admin');
  await add(platform.id, 'root@platform.test', 'Pat Platform', 'admin');
  adminToken = await t.login('admin@acme.test', PASSWORD);
});

afterAll(async () => {
  await t?.close();
});

describe('sign-in', () => {
  it('returns a session for accounts without a second factor', async () => {
    const response = await signIn('ADMIN@acme.test');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ mfaRequired: false, user: { email: 'admin@acme.test' } });
    const me = await t.request('GET', '/v1/auth/me', { token: response.body.token });
    expect(me.body).toMatchObject({ mfaEnabled: false, mustChangePassword: false, role: 'admin' });
  });

  it(`locks an account for a while after ${MAX_FAILED_LOGINS} failed attempts`, async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      expect((await signIn('locked@acme.test', 'wrong-password')).status).toBe(401);
    }
    const locked = await signIn('locked@acme.test');
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');

    const members = await t.request('GET', '/v1/users', { token: adminToken });
    const lou = members.body.find((entry: { email: string }) => entry.email === 'locked@acme.test');
    expect(lou.locked).toBe(true);

    // An administrator's password reset lifts the lock.
    const reset = await t.request('POST', `/v1/users/${lou.id}/reset-password`, {
      token: adminToken,
      body: { password: 'temporary-password-1' },
    });
    expect(reset.body).toMatchObject({ locked: false, mustChangePassword: true });
    expect((await signIn('locked@acme.test', 'temporary-password-1')).status).toBe(200);
  });

  it('refuses tokens issued before session versions existed', async () => {
    const legacy = await t.app.jwt.sign({
      sub: operatorId,
      org: orgId,
      orgType: 'manufacturer',
      role: 'operator',
    } as never);
    expect((await t.request('GET', '/v1/auth/me', { token: legacy })).status).toBe(401);
    // Session versions but no token id: such a token could not be signed out, so it is refused too.
    const noId = await t.app.jwt.sign({
      sub: operatorId,
      org: orgId,
      orgType: 'manufacturer',
      role: 'operator',
      ver: 0,
    });
    expect((await t.request('GET', '/v1/auth/me', { token: noId })).status).toBe(401);
  });
});

describe('signing out', () => {
  it('ends this session on the server at once, and only this one', async () => {
    const laptop = await t.login('admin@acme.test', PASSWORD);
    const phone = await t.login('admin@acme.test', PASSWORD);
    expect((await t.request('GET', '/v1/auth/me', { token: laptop })).status).toBe(200);

    const out = await t.request('POST', '/v1/auth/logout', { token: laptop });
    expect(out.status).toBe(204);
    const after = await t.request('GET', '/v1/auth/me', { token: laptop });
    expect(after.status).toBe(401);
    expect(after.body.error.message).toMatch(/session has ended/);
    // The same token cannot be used again, not even to sign out twice.
    expect((await t.request('POST', '/v1/auth/logout', { token: laptop })).status).toBe(401);
    expect((await t.request('GET', '/v1/lots', { token: laptop })).status).toBe(401);
    // Other sessions, and new sign-ins, are unaffected.
    expect((await t.request('GET', '/v1/auth/me', { token: phone })).status).toBe(200);
    expect(
      (await t.request('GET', '/v1/auth/me', { token: await t.login('admin@acme.test', PASSWORD) })).status,
    ).toBe(200);

    const { rows } = await t.db.query<{ expires_at: Date; revoked_at: Date }>(
      'SELECT expires_at, revoked_at FROM revoked_tokens',
    );
    expect(rows).toHaveLength(1);
    // Kept until the token would have expired (JWT_TTL, 8 hours by default), not forever.
    const hours = (rows[0]!.expires_at.getTime() - rows[0]!.revoked_at.getTime()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);
  });

  it('works while a password change is pending, and is recorded in the security log', async () => {
    const created = await t.request('POST', '/v1/users', {
      token: adminToken,
      body: {
        name: 'Sam Signout',
        email: 'signout@acme.test',
        role: 'viewer',
        password: 'temporary-password-3',
      },
    });
    expect(created.status).toBe(201);
    const token = await t.login('signout@acme.test', 'temporary-password-3');
    expect((await t.request('POST', '/v1/auth/logout', { token })).status).toBe(204);
    expect((await t.request('GET', '/v1/auth/me', { token })).status).toBe(401);

    const log = await t.request('GET', '/v1/audit', { token: adminToken });
    expect(log.status).toBe(200);
    const signedOut = log.body.entries.filter((entry: { action: string }) => entry.action === 'signed_out');
    expect(signedOut.map((entry: { user: { email: string } }) => entry.user.email)).toContain(
      'signout@acme.test',
    );
  });

  it('clears revoked tokens once they would have expired anyway', async () => {
    const { rows } = await t.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'admin@acme.test'");
    await t.db.query(
      `INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES (gen_random_uuid(), $1, now() - interval '1 minute')`,
      [rows[0]!.id],
    );
    const before = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM revoked_tokens');
    await t.request('POST', '/v1/auth/logout', { token: await t.login('admin@acme.test', PASSWORD) });
    const after = await t.db.query<{ n: number; expired: number }>(
      'SELECT count(*)::int AS n, count(*) FILTER (WHERE expires_at < now())::int AS expired FROM revoked_tokens',
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n); // one expired row cleared, one new row added
    expect(after.rows[0]!.expired).toBe(0);
  });

  it('is for people: API keys cannot sign out', async () => {
    const key = await t.request('POST', '/v1/api-keys', {
      token: adminToken,
      body: { name: 'ERP', scopes: ['read'] },
    });
    expect(key.status).toBe(201);
    const denied = await t.request('POST', '/v1/auth/logout', { token: key.body.key });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('API_KEY_NOT_ALLOWED');
  });
});

describe('two-factor sign-in', () => {
  let token: string;
  let secret: string;
  let enabledStep: number;
  let recoveryCodes: string[];

  it('needs the password to start, and a correct first code to switch on', async () => {
    token = await t.login('mfa@acme.test', PASSWORD);
    const wrong = await t.request('POST', '/v1/auth/mfa/setup', { token, body: { password: 'nope' } });
    expect(wrong.status).toBe(422);

    const setup = await t.request('POST', '/v1/auth/mfa/setup', { token, body: { password: PASSWORD } });
    expect(setup.status).toBe(200);
    secret = setup.body.secret;
    expect(setup.body.otpauthUri).toContain(`secret=${secret}`);
    expect(setup.body.qrSvg).toContain('<svg');

    const badCode = await t.request('POST', '/v1/auth/mfa/enable', { token, body: { code: '000000' } });
    expect(badCode.status).toBe(422);

    enabledStep = totpStep();
    const enabled = await t.request('POST', '/v1/auth/mfa/enable', {
      token,
      body: { code: totpCode(secret, enabledStep) },
    });
    expect(enabled.status).toBe(200);
    expect(enabled.body.user.mfaEnabled).toBe(true);
    recoveryCodes = enabled.body.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(recoveryCodes[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);

    // Switching it on ended the old session; the new token works.
    expect((await t.request('GET', '/v1/auth/me', { token })).status).toBe(401);
    token = enabled.body.token;
    expect((await t.request('GET', '/v1/auth/me', { token })).body.mfaEnabled).toBe(true);
  });

  it('asks for a code after the password, and accepts each code once', async () => {
    const first = await signIn('mfa@acme.test');
    expect(first.body).toEqual({ mfaRequired: true, challenge: expect.any(String) });

    // The step after the one used to switch it on: inside the accepted window, and not used yet.
    const code = totpCode(secret, enabledStep + 1);
    const ok = await t.request('POST', '/v1/auth/login/mfa', {
      body: { challenge: first.body.challenge, code },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe('mfa@acme.test');

    const replay = await t.request('POST', '/v1/auth/login/mfa', {
      body: { challenge: first.body.challenge, code },
    });
    expect(replay.status).toBe(401);

    const forged = await t.request('POST', '/v1/auth/login/mfa', {
      body: { challenge: `${first.body.challenge}x`, code },
    });
    expect(forged.status).toBe(401);
  });

  it('accepts each recovery code once, in any case and spacing', async () => {
    const { challenge } = (await signIn('mfa@acme.test')).body;
    const spaced = recoveryCodes[0]!.toUpperCase().replace('-', ' ');
    const used = await t.request('POST', '/v1/auth/login/mfa', { body: { challenge, code: spaced } });
    expect(used.status).toBe(200);
    const again = await t.request('POST', '/v1/auth/login/mfa', {
      body: { challenge, code: recoveryCodes[0] },
    });
    expect(again.status).toBe(401);
  });

  it('replaces recovery codes, and turns off only with password and code', async () => {
    const regenerated = await t.request('POST', '/v1/auth/mfa/recovery-codes', {
      token,
      body: { code: recoveryCodes[1] },
    });
    expect(regenerated.status).toBe(200);
    const fresh: string[] = regenerated.body.recoveryCodes;
    expect(fresh).toHaveLength(10);

    const { challenge } = (await signIn('mfa@acme.test')).body;
    const oldCode = await t.request('POST', '/v1/auth/login/mfa', {
      body: { challenge, code: recoveryCodes[2] },
    });
    expect(oldCode.status).toBe(401);

    const wrongPassword = await t.request('POST', '/v1/auth/mfa/disable', {
      token,
      body: { password: 'nope', code: fresh[0] },
    });
    expect(wrongPassword.status).toBe(422);
    const off = await t.request('POST', '/v1/auth/mfa/disable', {
      token,
      body: { password: PASSWORD, code: fresh[0] },
    });
    expect(off.status).toBe(200);
    expect(off.body.user.mfaEnabled).toBe(false);
    expect((await signIn('mfa@acme.test')).body.mfaRequired).toBe(false);
  });
});

describe('passwords and sessions', () => {
  it('changes a password: wrong current refused, other sessions ended', async () => {
    const first = await t.login('op@acme.test', PASSWORD);
    const second = await t.login('op@acme.test', PASSWORD);
    const wrong = await t.request('POST', '/v1/auth/password', {
      token: first,
      body: { currentPassword: 'nope', newPassword: 'another-long-password' },
    });
    expect(wrong.status).toBe(422);
    const short = await t.request('POST', '/v1/auth/password', {
      token: first,
      body: { currentPassword: PASSWORD, newPassword: 'short' },
    });
    expect(short.status).toBe(400);

    const changed = await t.request('POST', '/v1/auth/password', {
      token: first,
      body: { currentPassword: PASSWORD, newPassword: 'another-long-password' },
    });
    expect(changed.status).toBe(200);
    expect((await t.request('GET', '/v1/auth/me', { token: second })).status).toBe(401);
    expect((await t.request('GET', '/v1/auth/me', { token: changed.body.token })).status).toBe(200);
    expect((await signIn('op@acme.test', 'another-long-password')).status).toBe(200);

    const revoked = await t.request('POST', '/v1/auth/sessions/revoke', { token: changed.body.token });
    expect(revoked.status).toBe(200);
    expect((await t.request('GET', '/v1/auth/me', { token: changed.body.token })).status).toBe(401);
    expect((await t.request('GET', '/v1/auth/me', { token: revoked.body.token })).status).toBe(200);
  });

  it('holds a new user at the password change until they pick their own', async () => {
    const created = await t.request('POST', '/v1/users', {
      token: adminToken,
      body: { name: 'Nina New', email: 'new@acme.test', role: 'operator', password: 'temporary-password-2' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ mustChangePassword: true, active: true, role: 'operator' });

    const token = await t.login('new@acme.test', 'temporary-password-2');
    const blocked = await t.request('GET', '/v1/lots', { token });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await t.request('GET', '/v1/auth/me', { token })).body.mustChangePassword).toBe(true);

    const changed = await t.request('POST', '/v1/auth/password', {
      token,
      body: { currentPassword: 'temporary-password-2', newPassword: 'nina-chose-this-one' },
    });
    expect(changed.body.user.mustChangePassword).toBe(false);
    expect((await t.request('GET', '/v1/lots', { token: changed.body.token })).status).toBe(200);
  });
});

describe('team management', () => {
  const NINA = 'nina-chose-this-one';
  const member = async (email: string) =>
    (await t.request('GET', '/v1/users', { token: adminToken })).body.find(
      (entry: { email: string }) => entry.email === email,
    );

  it('lets only administrators add people, with unique emails', async () => {
    const operator = (await signIn('new@acme.test', NINA)).body.token;
    const body = {
      name: 'Someone',
      email: 'someone@acme.test',
      role: 'viewer',
      password: 'temporary-password-3',
    };
    expect((await t.request('POST', '/v1/users', { token: operator, body })).status).toBe(403);
    expect((await t.request('POST', '/v1/users', { token: adminToken, body })).status).toBe(201);
    expect((await t.request('POST', '/v1/users', { token: adminToken, body })).status).toBe(409);
  });

  it('applies a role change on the very next request', async () => {
    const nina = await member('new@acme.test');
    const token = (await signIn('new@acme.test', NINA)).body.token;
    expect((await t.request('POST', '/v1/anchors/run', { token })).status).toBe(200);
    await t.request('PATCH', `/v1/users/${nina.id}`, { token: adminToken, body: { role: 'viewer' } });
    expect((await t.request('POST', '/v1/anchors/run', { token })).status).toBe(403);
  });

  it('deactivates people at once', async () => {
    const nina = await member('new@acme.test');
    const token = (await signIn('new@acme.test', NINA)).body.token;
    const off = await t.request('PATCH', `/v1/users/${nina.id}`, {
      token: adminToken,
      body: { active: false },
    });
    expect(off.body.active).toBe(false);
    expect((await t.request('GET', '/v1/auth/me', { token })).status).toBe(401);
    expect((await signIn('new@acme.test', NINA)).status).toBe(403);
    await t.request('PATCH', `/v1/users/${nina.id}`, { token: adminToken, body: { active: true } });
    expect((await signIn('new@acme.test', NINA)).status).toBe(200);
  });

  it('never leaves an organisation without an active administrator', async () => {
    const admin = await member('admin@acme.test');
    const nina = await member('new@acme.test');
    const selfDemotion = await t.request('PATCH', `/v1/users/${admin.id}`, {
      token: adminToken,
      body: { role: 'operator' },
    });
    expect(selfDemotion.status).toBe(422);

    // With a second administrator, one may hand over to the other.
    await t.request('PATCH', `/v1/users/${nina.id}`, { token: adminToken, body: { role: 'admin' } });
    const ninaAdmin = (await signIn('new@acme.test', NINA)).body.token;
    const handOver = await t.request('PATCH', `/v1/users/${admin.id}`, {
      token: ninaAdmin,
      body: { role: 'operator' },
    });
    expect(handOver.status).toBe(200);

    // Now Nina is the only one: not even a platform administrator may remove her.
    const root = await t.login('root@platform.test', PASSWORD);
    const removeLast = await t.request('PATCH', `/v1/users/${nina.id}`, {
      token: root,
      body: { active: false },
    });
    expect(removeLast.status).toBe(422);

    const restored = await t.request('PATCH', `/v1/users/${admin.id}`, {
      token: ninaAdmin,
      body: { role: 'admin' },
    });
    expect(restored.status).toBe(200);
  });

  it('keeps organisations apart, except for platform administrators', async () => {
    const other = await t.login('admin@other.test', PASSWORD);
    const nina = await member('new@acme.test');
    const foreign = await t.request('PATCH', `/v1/users/${nina.id}`, {
      token: other,
      body: { name: 'Hacked' },
    });
    expect(foreign.status).toBe(404);
    expect((await t.request('GET', `/v1/users?orgId=${orgId}`, { token: other })).status).toBe(403);

    const root = await t.login('root@platform.test', PASSWORD);
    const listed = await t.request('GET', `/v1/users?orgId=${otherOrgId}`, { token: root });
    expect(listed.body.map((entry: { email: string }) => entry.email)).toEqual(['admin@other.test']);
  });

  it('records security events in an append-only log that only administrators read', async () => {
    const log = await t.request('GET', '/v1/audit?limit=200', { token: adminToken });
    expect(log.status).toBe(200);
    const actions = log.body.entries.map((entry: { action: string }) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'login',
        'login_failed',
        'account_locked',
        'password_reset',
        'mfa_enabled',
        'recovery_code_used',
        'recovery_codes_regenerated',
        'mfa_disabled',
        'password_changed',
        'sessions_revoked',
        'user_created',
        'user_updated',
      ]),
    );
    const operator = (await signIn('op@acme.test', 'another-long-password')).body.token;
    const denied = await t.request('GET', '/v1/audit', { token: operator });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');

    await expect(t.db.query(`UPDATE audit_log SET action = 'login'`)).rejects.toThrow(/cannot be changed/);
    await expect(t.db.query('DELETE FROM audit_log')).rejects.toThrow(/cannot be deleted/);
  });
});
