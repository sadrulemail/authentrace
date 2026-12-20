import { createServer } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createMailer } from '../src/lib/mailer.js';
import { DEMO_PASSWORD, seedDemoData } from '../src/seed/demo.js';
import { renderEmail } from '../src/services/emails.js';
import { createTestApp, FakeMailer, silentLog, TEST_ENV, type TestApp } from './helpers.js';

const mailer = new FakeMailer();
let t: TestApp;
let delta: string;
let riverstone: string;
let deltaOrg: string;
let gtin: string;

const send = () => t.services.emails.dispatchDue();
const to = (address: string) => mailer.sent.filter((message) => message.to === address);
const post = (token: string, url: string, body: unknown) => t.request('POST', url, { token, body });
const askReset = (email: string) => t.request('POST', '/v1/auth/password-reset', { body: { email } });
const confirm = (token: string, password: string) =>
  t.request('POST', '/v1/auth/password-reset/confirm', { body: { token, password } });

/** The password email as it arrives, once the detached request has queued it. */
async function resetToken(email: string): Promise<string> {
  await askReset(email);
  return vi.waitFor(async () => {
    await send();
    const message = to(email).at(-1);
    const token = message?.text.match(/reset-password#token=(\S+)/)?.[1];
    if (!token) throw new Error('not sent yet');
    return token;
  });
}

beforeAll(async () => {
  t = await createTestApp({ mailer });
  await seedDemoData(t.services, silentLog);
  delta = await t.login('warehouse@deltapharma.test');
  riverstone = await t.login('qa@riverstone.test');
  deltaOrg = (await t.request('GET', '/v1/auth/me', { token: delta })).body.organization.id;
  const { rows } = await t.db.query<{ gtin: string }>(
    "SELECT p.gtin FROM batches b JOIN products p ON p.id = b.product_id WHERE b.lot = 'NPC-2611A'",
  );
  gtin = rows[0]!.gtin;
}, 120_000);

beforeEach(async () => {
  mailer.failing = null;
  mailer.sent.length = 0;
  // What the demo data and earlier tests queued is not the subject here.
  await t.db.query('DELETE FROM emails');
});

afterAll(async () => {
  await t?.close();
});

describe('email about platform events', () => {
  it('tells the receiver about a shipment, and nobody else', async () => {
    const { rows } = await t.db.query<{ id: string }>('SELECT id FROM products WHERE gtin = $1', [gtin]);
    const day = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    const lot = await post(riverstone, '/v1/lots', {
      productId: rows[0]!.id,
      lot: 'MAIL-1',
      quantity: 3,
      manufacturedOn: day,
      facility: 'Savar plant',
      originCountry: 'BD',
      serialPrefix: 'ML',
    });
    await post(riverstone, `/v1/lots/${lot.body.id}/events`, {
      type: 'shipped',
      recipientOrgId: deltaOrg,
      data: { reference: 'SO-9\r\nBcc: x@example.com' },
    });
    expect(await send()).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    const [message] = mailer.sent;
    expect(message).toMatchObject({
      to: 'warehouse@deltapharma.test',
      subject: 'On its way from Riverstone Pharmaceuticals Ltd.',
    });
    expect(message!.text).toContain('shipped 3 units of Napacet 500 mg Tablets, lot MAIL-1 to you');
    expect(message!.text).toContain('Reference: SO-9 Bcc: x@example.com');
    expect(message!.text).toContain('https://verify.example.test/app/shipments');

    // Sent messages are not sent again, and their text is not kept.
    expect(await send()).toBe(0);
    const stored = await t.db.query<{ status: string; body: object }>('SELECT status, body FROM emails');
    expect(stored.rows).toEqual([{ status: 'sent', body: {} }]);
  });

  it('reaches everyone a recall concerns, except who opted out', async () => {
    const off = await t.request('PATCH', '/v1/auth/me', {
      token: riverstone,
      body: { emailTopics: ['shipments', 'flagged_scans', 'shipments'] },
    });
    expect(off.body.emailTopics).toEqual(['shipments', 'flagged_scans']);
    const { rows } = await t.db.query<{ id: string }>("SELECT id FROM batches WHERE lot = 'MAIL-1'");
    await post(riverstone, `/v1/lots/${rows[0]!.id}/recall`, { reason: 'Label <b>mix-up</b>' });
    await send();
    const addresses = mailer.sent.map((message) => message.to);
    expect(addresses).toEqual(
      expect.arrayContaining(['warehouse@deltapharma.test', 'inspector@ndra.test', 'admin@authentrace.test']),
    );
    expect(addresses).not.toContain('qa@riverstone.test');
    expect(addresses).not.toContain('ops@greenloom.test');
    expect(mailer.sent[0]!.html).toContain('Label &#60;b&#62;mix-up&#60;/b&#62;');
    expect(mailer.sent[0]!.html).not.toContain('<b>');
  });

  it('sends one email an hour about flagged scans, without repeating what was typed in', async () => {
    const forge = (serial: string) =>
      t.request('POST', '/v1/verify', {
        body: { gtin, lot: 'see evil.example', serial, deviceId: 'a-forger-device' },
      });
    expect((await forge('one')).body.verdict).toBe('counterfeit');
    expect((await forge('two')).body.verdict).toBe('counterfeit');
    await send();
    expect(mailer.sent.map((message) => message.to)).toEqual(['qa@riverstone.test']);
    expect(mailer.sent[0]!.subject).toBe('Flagged scan: Napacet 500 mg Tablets');
    expect(mailer.sent[0]!.text).not.toContain('evil');
  });

  it('retries when the mail server fails, then gives up', async () => {
    await t.services.emails.sendToUser(
      { id: await userId('warehouse@deltapharma.test'), email: 'w@x.test' },
      'test',
      {
        subject: 'Hello',
        lines: ['A line'],
      },
    );
    mailer.failing = '421 try again later';
    expect(await send()).toBe(1);
    expect(await send()).toBe(0); // not before its next turn
    const row = async () =>
      (
        await t.db.query<{ status: string; attempts: number; last_error: string; body: object }>(
          'SELECT status, attempts, last_error, body FROM emails',
        )
      ).rows[0]!;
    expect(await row()).toMatchObject({ status: 'pending', attempts: 1, last_error: '421 try again later' });

    mailer.failing = null;
    await t.db.query('UPDATE emails SET next_attempt_at = now()');
    await send();
    expect(mailer.sent).toHaveLength(1);

    await t.db.query("UPDATE emails SET status = 'pending', attempts = 5, next_attempt_at = now()");
    mailer.failing = '550 no such mailbox';
    await send();
    expect(await row()).toMatchObject({ status: 'failed', attempts: 6, body: {} });
  });

  it('drops messages to people whose account was disabled meanwhile', async () => {
    const id = await userId('warehouse@deltapharma.test');
    await t.services.emails.sendToUser({ id, email: 'w@x.test' }, 'test', { subject: 'Hi', lines: ['A'] });
    await t.db.query('UPDATE users SET active = false WHERE id = $1', [id]);
    expect(await send()).toBe(0);
    await t.db.query('UPDATE users SET active = true WHERE id = $1', [id]);
    expect(await send()).toBe(0);
  });
});

async function userId(email: string) {
  return (await t.db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0]!.id;
}

describe('password reset by email', () => {
  const email = 'store@citycare.test';

  it('answers the same whether or not the address has an account', async () => {
    const known = await askReset(email);
    const unknown = await askReset('nobody@example.com');
    expect(known.status).toBe(202);
    expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
    await vi.waitFor(async () => {
      await send();
      expect(mailer.sent.map((message) => message.to)).toEqual([email]);
    });
    expect(mailer.sent[0]!.text).toContain('You can ignore this email');
  });

  it('sets the password once, ends every session and lifts a lock-out', async () => {
    const old = await t.login(email);
    const token = await resetToken(email);
    await t.db.query("UPDATE users SET locked_until = now() + interval '15 minutes' WHERE email = $1", [
      email,
    ]);

    expect((await confirm(token, 'short')).status).toBe(400);
    expect((await confirm(`${token.slice(0, -2)}xx`, 'a-brand-new-password')).status).toBe(400);
    expect((await confirm(token, 'a-brand-new-password')).status).toBe(204);
    expect((await t.request('GET', '/v1/auth/me', { token: old })).status).toBe(401);
    expect(
      (await t.request('POST', '/v1/auth/login', { body: { email, password: DEMO_PASSWORD } })).status,
    ).toBe(401);
    await t.login(email, 'a-brand-new-password');

    const again = await confirm(token, 'another-new-password');
    expect(again.status).toBe(400);
    expect(again.body.error.message).toMatch(/expired or was already used/);

    await send();
    expect(to(email).at(-1)!.subject).toBe('Your AuthenTrace password was changed');
    const { rows } = await t.db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE action LIKE 'password_reset_%' ORDER BY created_at`,
    );
    expect(rows.map((row) => row.action)).toEqual(
      expect.arrayContaining(['password_reset_requested', 'password_reset_by_email']),
    );
  });

  it('sends no second link within a few minutes, and no link to a disabled account', async () => {
    await resetToken(email);
    await askReset(email);
    await t.db.query('UPDATE users SET active = false WHERE email = $1', ['store@freshmart.test']);
    await askReset('store@freshmart.test');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await send();
    expect(mailer.sent.map((message) => message.to)).toEqual([email]);
  });

  it('does not accept other tokens signed by the platform', async () => {
    const id = await userId(email);
    const { rows } = await t.db.query<{ session_version: number }>(
      'SELECT session_version FROM users WHERE id = $1',
      [id],
    );
    const other = t.services.vault.signToken(
      'mfa-challenge',
      { sub: id, ver: rows[0]!.session_version },
      300,
    );
    expect((await confirm(other, 'a-brand-new-password')).status).toBe(400);
  });

  it('says so when the platform sends no email', async () => {
    const app = await createTestApp();
    try {
      expect((await app.request('GET', '/v1/meta')).body.email).toBe(false);
      const response = await app.request('POST', '/v1/auth/password-reset', { body: { email } });
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe('EMAIL_UNAVAILABLE');
    } finally {
      await app.close();
    }
    expect((await t.request('GET', '/v1/meta')).body.email).toBe(true);
  });
});

describe('mail settings and delivery', () => {
  it('needs a sender address with an SMTP server', () => {
    const load = (env: Record<string, string>) => loadConfig({ ...TEST_ENV, ...env });
    expect(load({}).email.smtp).toBeNull();
    expect(() => load({ SMTP_URL: 'smtp://mail.test' })).toThrow(/EMAIL_FROM/);
    expect(() => load({ SMTP_URL: 'https://mail.test', EMAIL_FROM: 'a@b.test' })).toThrow(/SMTP_URL/);
    expect(load({ SMTP_URL: 'smtp://mail.test:25', EMAIL_FROM: 'a@b.test' }).email.smtp).toEqual({
      smtpUrl: 'smtp://mail.test:25',
      from: 'a@b.test',
    });
  });

  it('speaks SMTP to a real server', async () => {
    const lines: string[] = [];
    const server = createServer((socket) => {
      let data = false;
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n')) {
          if (!line && !data) continue;
          lines.push(line);
          if (data) {
            if (line === '.') {
              data = false;
              socket.write('250 queued\r\n');
            }
          } else if (line === 'DATA') {
            data = true;
            socket.write('354 go\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 ok\r\n');
        }
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const real = createMailer({
      smtpUrl: `smtp://127.0.0.1:${port}`,
      from: 'AuthenTrace <no-reply@example.test>',
    });
    try {
      const content = renderEmail({ lines: ['নমস্কার & hello'] }, 'Footer');
      await real.send({ to: 'pat@example.test', subject: 'Lot recalled', ...content });
    } finally {
      real.close();
      server.close();
    }
    expect(lines).toContain('MAIL FROM:<no-reply@example.test>');
    expect(lines).toContain('RCPT TO:<pat@example.test>');
    expect(lines).toContain('Subject: Lot recalled');
    expect(lines).toContain('Auto-Submitted: auto-generated');
  });
});
