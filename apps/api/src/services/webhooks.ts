import { WEBHOOK_TEST_EVENT, type WebhookDeliveryStatus, type WebhookEvent } from '@authentrace/core';
import { isIP } from 'node:net';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { describeNetworkError, hostOf, isPublicAddress, postJson, type PostResult } from '../lib/outbound.js';
import { newWebhookSecret, signWebhook } from '../lib/webhook-signature.js';
import { assertAdmin } from './api-keys.js';
import type { AuditLog } from './audit.js';
import type { RequestContext } from './users.js';
import { iso, isoOrNull, type Logger } from './util.js';

/** Waits between attempts, after the Standard Webhooks example: ten attempts over about three days. */
const RETRY_DELAYS_SECONDS = [5, 300, 1800, 7200, 18_000, 36_000, 50_400, 72_000, 86_400];
const MAX_WEBHOOKS = 10;
/** A claimed delivery is not picked up again for this long, even if the process dies mid-request. */
const LEASE_SECONDS = 120;
/** After a rotation, the previous secret keeps signing alongside the new one for this long. */
const PREVIOUS_SECRET_HOURS = 24;
const RETENTION_DAYS = 30;
const BATCH_SIZE = 25;
const USER_AGENT = 'AuthenTrace-Webhooks/1.0';

export interface WebhookOptions {
  intervalSeconds: number;
  timeoutSeconds: number;
  /** Development only: lets webhooks reach localhost and private networks, over plain http too. */
  allowPrivateNetworks: boolean;
  /** Base URL of the web app, for links in payloads. */
  portalUrl: string;
}

/** Who may receive an event, besides the platform operator and regulators (who see everything). */
export type Audience = { lotId: string } | { gtin: string; itemId: string | null } | { orgIds: string[] };

export interface PlatformEvent {
  type: WebhookEvent;
  data: Record<string, unknown>;
  /** Adds a link to the page in the web app. */
  portalPath?: string;
}

/** The organisations that see the subject in the portal (see lotVisibility and scanVisibility). */
export async function audienceOf(db: Queryable, audience: Audience): Promise<string[]> {
  if ('orgIds' in audience) return audience.orgIds;
  const { rows } =
    'lotId' in audience
      ? await db.query<{ org_id: string | null }>(
          `SELECT p.org_id FROM batches b JOIN products p ON p.id = b.product_id WHERE b.id = $1
           UNION SELECT custodian_org_id FROM items WHERE batch_id = $1
           UNION SELECT pending_recipient_org_id FROM items WHERE batch_id = $1
           UNION SELECT actor_org_id FROM events WHERE batch_id = $1
           UNION SELECT recipient_org_id FROM events WHERE batch_id = $1`,
          [audience.lotId],
        )
      : await db.query<{ org_id: string | null }>(
          `SELECT org_id FROM products WHERE gtin = $1
           UNION SELECT custodian_org_id FROM items WHERE id = $2::uuid`,
          [audience.gtin, audience.itemId],
        );
  return rows.flatMap((row) => (row.org_id ? [row.org_id] : []));
}

export interface WebhookView {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  active: boolean;
  disabledReason: string | null;
  /** While a rotated secret still signs alongside the new one. */
  previousSecretExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string };
  deliveries: {
    pending: number;
    failedLastDay: number;
    last: { status: WebhookDeliveryStatus; at: string; responseStatus: number | null } | null;
  };
}

export interface DeliveryView {
  id: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  payload: unknown;
}

interface WebhookRow {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  active: boolean;
  disabled_reason: string | null;
  previous_secret_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
  created_by: string;
  creator_name: string;
  pending: number;
  failed_last_day: number;
  last_status: WebhookDeliveryStatus | null;
  last_at: Date | null;
  last_response_status: number | null;
}

interface DeliveryRow {
  id: string;
  event_type: string;
  body: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  response_status: number | null;
  duration_ms: number | null;
  last_error: string | null;
  created_at: Date;
  last_attempt_at: Date | null;
  next_attempt_at: Date;
  delivered_at: Date | null;
}

interface OutgoingRow {
  id: string;
  webhook_id: string;
  org_id: string;
  event_type: string;
  body: string;
  attempts: number;
  created_at: Date;
  url: string;
  active: boolean;
  secret: string;
  previous_secret: string | null;
  previous_secret_expires_at: Date | null;
}

const SELECT_WEBHOOKS = /* sql */ `
  SELECT w.id, w.url, w.description, w.events, w.active, w.disabled_reason, w.previous_secret_expires_at,
         w.created_at, w.updated_at, w.created_by, u.name AS creator_name,
         (SELECT count(*)::int FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'pending') AS pending,
         (SELECT count(*)::int FROM webhook_deliveries d
          WHERE d.webhook_id = w.id AND d.status = 'failed' AND d.created_at > now() - interval '1 day') AS failed_last_day,
         last.status AS last_status, last.last_attempt_at AS last_at, last.response_status AS last_response_status
  FROM webhooks w
  JOIN users u ON u.id = w.created_by
  LEFT JOIN LATERAL (
    SELECT d.status, d.last_attempt_at, d.response_status FROM webhook_deliveries d
    WHERE d.webhook_id = w.id AND d.last_attempt_at IS NOT NULL
    ORDER BY d.last_attempt_at DESC LIMIT 1
  ) last ON true`;

/** The URL without its query string, for the security log (query strings often carry tokens). */
function loggedUrl(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

/**
 * Webhooks: partners subscribe an HTTPS endpoint to events (flagged scans, consumer reports,
 * recalls) and receive them signed per the Standard Webhooks specification.
 *
 * Events are written to an outbox (`webhook_deliveries`) in the same transaction as the change
 * they report, so none is lost or sent for a change that rolled back; a background loop delivers
 * them at least once, retrying with backoff for about three days, and disables an endpoint that
 * answers 410 Gone or keeps failing. Each organisation only receives events it could see in the
 * portal.
 */
export class WebhookService {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<number> | null = null;
  private lastPruned = 0;

  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly audit: AuditLog,
    private readonly options: WebhookOptions,
    private readonly log: Logger,
  ) {}

  // ---------------------------------------------------------------- endpoints

  async list(actor: Actor): Promise<{ webhooks: WebhookView[] }> {
    assertAdmin(actor);
    const { rows } = await this.db.query<WebhookRow>(
      `${SELECT_WEBHOOKS} WHERE w.org_id = $1 ORDER BY w.created_at`,
      [actor.orgId],
    );
    return { webhooks: rows.map((row) => this.toView(row)) };
  }

  async create(
    actor: Actor,
    input: { url: string; description?: string | null | undefined; events: WebhookEvent[] },
    context: RequestContext = {},
  ): Promise<{ webhook: WebhookView; secret: string }> {
    assertAdmin(actor);
    const url = this.checkUrl(input.url);
    const events = [...new Set(input.events)];
    const secret = newWebhookSecret();
    const id = await this.db.transaction(async (tx) => {
      // Serialises endpoint creation per organisation, so the limit holds under concurrent requests.
      await tx.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [actor.orgId]);
      const { rows: counted } = await tx.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM webhooks WHERE org_id = $1',
        [actor.orgId],
      );
      if ((counted[0]?.count ?? 0) >= MAX_WEBHOOKS) {
        throw conflict(`An organisation can have at most ${MAX_WEBHOOKS} webhook endpoints.`);
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO webhooks (org_id, url, description, events, secret, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          actor.orgId,
          url,
          input.description?.trim() || null,
          events,
          this.vault.encrypt(secret),
          actor.userId,
        ],
      );
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'webhook_created',
          details: { url: loggedUrl(url), events: events.join(' ') },
          ip: context.ip,
        },
        tx,
      );
      return rows[0]!.id;
    });
    return { webhook: await this.get(actor, id), secret };
  }

  async update(
    actor: Actor,
    id: string,
    patch: {
      url?: string | undefined;
      description?: string | null | undefined;
      events?: WebhookEvent[] | undefined;
      active?: boolean | undefined;
    },
    context: RequestContext = {},
  ): Promise<WebhookView> {
    assertAdmin(actor);
    const url = patch.url === undefined ? null : this.checkUrl(patch.url);
    const events = patch.events ? [...new Set(patch.events)] : null;
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ url: string; active: boolean }>(
        'SELECT url, active FROM webhooks WHERE id = $1 AND org_id = $2 FOR UPDATE',
        [id, actor.orgId],
      );
      const current = rows[0];
      if (!current) throw notFound('Webhook');
      await tx.query(
        `UPDATE webhooks SET
           url = COALESCE($2, url),
           description = CASE WHEN $3::boolean THEN $4 ELSE description END,
           events = COALESCE($5, events),
           active = COALESCE($6, active),
           disabled_reason = CASE WHEN $6::boolean IS NULL THEN disabled_reason ELSE NULL END,
           updated_at = now()
         WHERE id = $1`,
        [
          id,
          url,
          patch.description !== undefined,
          patch.description?.trim() || null,
          events,
          patch.active ?? null,
        ],
      );
      if (current.active && patch.active === false) await this.cancelPending(tx, id);
      const changes = Object.keys(patch).filter((key) => patch[key as keyof typeof patch] !== undefined);
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'webhook_updated',
          details: {
            url: loggedUrl(url ?? current.url),
            changed: changes.join(' '),
            ...(patch.active === undefined ? {} : { active: patch.active }),
          },
          ip: context.ip,
        },
        tx,
      );
    });
    return this.get(actor, id);
  }

  async remove(actor: Actor, id: string, context: RequestContext = {}): Promise<void> {
    assertAdmin(actor);
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ url: string }>(
        'DELETE FROM webhooks WHERE id = $1 AND org_id = $2 RETURNING url',
        [id, actor.orgId],
      );
      if (!rows[0]) throw notFound('Webhook');
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'webhook_deleted',
          details: { url: loggedUrl(rows[0].url) },
          ip: context.ip,
        },
        tx,
      );
    });
  }

  /**
   * Issues a new signing secret. The previous one keeps signing alongside it for a day, so the
   * receiver can switch over without dropping a message.
   */
  async rotateSecret(
    actor: Actor,
    id: string,
    context: RequestContext = {},
  ): Promise<{ webhook: WebhookView; secret: string }> {
    assertAdmin(actor);
    const secret = newWebhookSecret();
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ url: string }>(
        `UPDATE webhooks
         SET previous_secret = secret, secret = $3,
             previous_secret_expires_at = now() + make_interval(hours => $4::int), updated_at = now()
         WHERE id = $1 AND org_id = $2 RETURNING url`,
        [id, actor.orgId, this.vault.encrypt(secret), PREVIOUS_SECRET_HOURS],
      );
      if (!rows[0]) throw notFound('Webhook');
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'webhook_updated',
          details: { url: loggedUrl(rows[0].url), changed: 'secret' },
          ip: context.ip,
        },
        tx,
      );
    });
    return { webhook: await this.get(actor, id), secret };
  }

  /** Sends a `webhook.test` message now and reports how the endpoint answered. */
  async test(actor: Actor, id: string): Promise<DeliveryView> {
    assertAdmin(actor);
    await this.get(actor, id);
    const body = JSON.stringify({
      type: WEBHOOK_TEST_EVENT,
      timestamp: new Date().toISOString(),
      data: { webhookId: id, message: 'Test message from AuthenTrace. Your endpoint is receiving webhooks.' },
    });
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO webhook_deliveries (webhook_id, event_type, body, next_attempt_at)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4::int)) RETURNING id`,
      [id, WEBHOOK_TEST_EVENT, body, LEASE_SECONDS],
    );
    const deliveryId = rows[0]!.id;
    await this.attempt(deliveryId, { retry: false });
    return this.delivery(id, deliveryId);
  }

  async deliveries(
    actor: Actor,
    id: string,
    query: { limit: number },
  ): Promise<{ deliveries: DeliveryView[] }> {
    assertAdmin(actor);
    await this.get(actor, id);
    const { rows } = await this.db.query<DeliveryRow>(
      `SELECT * FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [id, query.limit],
    );
    return { deliveries: rows.map((row) => this.toDeliveryView(row)) };
  }

  /** Sends a delivered or failed message again, once, now. */
  async redeliver(actor: Actor, id: string, deliveryId: string): Promise<DeliveryView> {
    assertAdmin(actor);
    const webhook = await this.get(actor, id);
    if (!webhook.active) throw conflict('Enable the endpoint before sending messages to it again.');
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = now() + make_interval(secs => $3::int)
       WHERE id = $1 AND webhook_id = $2 AND status <> 'pending' RETURNING id`,
      [deliveryId, id, LEASE_SECONDS],
    );
    if (!rows[0]) {
      await this.delivery(id, deliveryId); // 404 when it does not exist
      throw conflict('This message is already queued for delivery.');
    }
    await this.attempt(deliveryId, { retry: false });
    return this.delivery(id, deliveryId);
  }

  // ---------------------------------------------------------------- publishing

  /**
   * Queues an event for every active endpoint subscribed to it whose organisation may see it.
   * Call it with the transaction that makes the change, so the message exists exactly when the
   * change does. `portalPath` adds a link to the page in the web app.
   */
  async publish(db: Queryable, event: PlatformEvent, audience: Audience): Promise<void> {
    const { rows } = await db.query<{ subscribed: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM webhooks WHERE active AND $1 = ANY (events)) AS subscribed',
      [event.type],
    );
    if (!rows[0]?.subscribed) return;
    const orgIds = await audienceOf(db, audience);
    const body = JSON.stringify({
      type: event.type,
      timestamp: new Date().toISOString(),
      data: event.portalPath
        ? { ...event.data, portalUrl: `${this.options.portalUrl}${event.portalPath}` }
        : event.data,
    });
    await db.query(
      `INSERT INTO webhook_deliveries (webhook_id, event_type, body)
       SELECT w.id, $1, $2 FROM webhooks w JOIN organizations o ON o.id = w.org_id
       WHERE w.active AND $1 = ANY (w.events)
         AND (w.org_id = ANY ($3::uuid[]) OR o.type IN ('platform', 'regulator'))`,
      [event.type, body, orgIds],
    );
  }

  // ---------------------------------------------------------------- delivery

  start(): void {
    if (this.options.intervalSeconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      this.dispatchDue().catch((error: unknown) => this.log.error({ err: error }, 'Webhook delivery failed'));
    }, this.options.intervalSeconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
  }

  /** Sends the messages that are due. Returns how many were attempted. */
  dispatchDue(): Promise<number> {
    this.inFlight ??= this.sendDue().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async sendDue(): Promise<number> {
    await this.prune();
    // Claimed with a lease, so several API instances never send the same message at once.
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE webhook_deliveries SET next_attempt_at = now() + make_interval(secs => $2::int)
       WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= now()
                    ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id`,
      [BATCH_SIZE, LEASE_SECONDS],
    );
    await Promise.all(rows.map((row) => this.attempt(row.id, { retry: true })));
    return rows.length;
  }

  private async attempt(deliveryId: string, { retry }: { retry: boolean }): Promise<void> {
    const { rows } = await this.db.query<OutgoingRow>(
      `SELECT d.id, d.webhook_id, w.org_id, d.event_type, d.body, d.attempts, d.created_at, w.url, w.active,
              w.secret, w.previous_secret, w.previous_secret_expires_at
       FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.id = $1`,
      [deliveryId],
    );
    const delivery = rows[0];
    if (!delivery) return;
    if (!delivery.active && delivery.event_type !== WEBHOOK_TEST_EVENT) {
      await this.db.query(`UPDATE webhook_deliveries SET status = 'failed', last_error = $2 WHERE id = $1`, [
        deliveryId,
        'The endpoint was disabled before delivery',
      ]);
      return;
    }

    const secrets = [this.vault.decrypt(delivery.secret)];
    if (
      delivery.previous_secret &&
      delivery.previous_secret_expires_at &&
      new Date(delivery.previous_secret_expires_at).getTime() > Date.now()
    ) {
      secrets.push(this.vault.decrypt(delivery.previous_secret));
    }
    // One id per message and endpoint, the same on every retry, so receivers can de-duplicate.
    const messageId = `msg_${delivery.id.replaceAll('-', '')}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const timeoutMs = this.options.timeoutSeconds * 1000;

    let result: PostResult | null = null;
    let error: string | null = null;
    try {
      result = await postJson(
        delivery.url,
        delivery.body,
        {
          'user-agent': USER_AGENT,
          'webhook-id': messageId,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': signWebhook(secrets, messageId, timestamp, delivery.body),
        },
        { timeoutMs, allowPrivateNetworks: this.options.allowPrivateNetworks },
      );
    } catch (failure) {
      error = describeNetworkError(failure, timeoutMs);
    }
    const attempts = delivery.attempts + 1;
    const status = result?.status ?? null;

    if (status !== null && status >= 200 && status < 300) {
      await this.db.query(
        `UPDATE webhook_deliveries
         SET status = 'delivered', attempts = $2, last_attempt_at = now(), response_status = $3, duration_ms = $4,
             last_error = NULL, delivered_at = now()
         WHERE id = $1`,
        [deliveryId, attempts, status, result!.durationMs],
      );
      return;
    }
    if (status !== null) {
      error =
        status >= 300 && status < 400
          ? `Redirect (HTTP ${status}): redirects are not followed, use the final URL`
          : `HTTP ${status}`;
    }

    const delay = retry && status !== 410 ? RETRY_DELAYS_SECONDS[attempts - 1] : undefined;
    if (delay === undefined) {
      await this.db.query(
        `UPDATE webhook_deliveries
         SET status = 'failed', attempts = $2, last_attempt_at = now(), response_status = $3, duration_ms = $4,
             last_error = $5
         WHERE id = $1`,
        [deliveryId, attempts, status, result?.durationMs ?? null, error],
      );
      if (status === 410) {
        await this.disable(delivery, 'The endpoint answered 410 Gone');
      } else if (retry) {
        await this.disableIfFailing(delivery);
      }
      return;
    }
    // Retry-After (429, 503) is honoured up to a day; a little jitter spreads retries out.
    const wait =
      Math.min(Math.max(delay, result?.retryAfterSeconds ?? 0), 86_400) * (1 + Math.random() * 0.1);
    await this.db.query(
      `UPDATE webhook_deliveries
       SET attempts = $2, last_attempt_at = now(), response_status = $3, duration_ms = $4, last_error = $5,
           next_attempt_at = now() + make_interval(secs => $6::double precision)
       WHERE id = $1`,
      [deliveryId, attempts, status, result?.durationMs ?? null, error, wait],
    );
  }

  /** After a message ran out of retries: disable the endpoint unless something got through since. */
  private async disableIfFailing(delivery: OutgoingRow): Promise<void> {
    const { rows } = await this.db.query<{ recovered: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM webhook_deliveries
                      WHERE webhook_id = $1 AND status = 'delivered' AND delivered_at >= $2) AS recovered`,
      [delivery.webhook_id, delivery.created_at],
    );
    if (!rows[0]?.recovered) {
      await this.disable(
        delivery,
        'Every message failed for three days. Fix the endpoint, then enable it again.',
      );
    }
  }

  private async disable(delivery: OutgoingRow, reason: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ url: string }>(
        `UPDATE webhooks SET active = false, disabled_reason = $2, updated_at = now()
         WHERE id = $1 AND active RETURNING url`,
        [delivery.webhook_id, reason],
      );
      if (!rows[0]) return;
      await this.cancelPending(tx, delivery.webhook_id);
      await this.audit.record(
        {
          orgId: delivery.org_id,
          userId: null,
          action: 'webhook_updated',
          details: { url: loggedUrl(rows[0].url), active: false, reason },
        },
        tx,
      );
    });
    this.log.warn({ webhookId: delivery.webhook_id, reason }, 'Disabled a webhook endpoint');
  }

  private async cancelPending(db: Queryable, webhookId: string): Promise<void> {
    await db.query(
      `UPDATE webhook_deliveries SET status = 'failed', last_error = 'The endpoint was disabled before delivery'
       WHERE webhook_id = $1 AND status = 'pending'`,
      [webhookId],
    );
  }

  /** Finished messages are kept for 30 days. */
  private async prune(): Promise<void> {
    if (Date.now() - this.lastPruned < 3_600_000) return;
    this.lastPruned = Date.now();
    await this.db.query(
      `DELETE FROM webhook_deliveries
       WHERE status <> 'pending' AND created_at < now() - make_interval(days => $1::int)`,
      [RETENTION_DAYS],
    );
  }

  // ---------------------------------------------------------------- helpers

  /**
   * Webhook URLs must be https and point to a public host. The check is repeated against the
   * resolved address at every delivery, where it cannot be bypassed with DNS tricks.
   */
  private checkUrl(raw: string): string {
    const url = new URL(raw);
    if (url.username || url.password) {
      throw badRequest('The URL must not contain a user name or password.');
    }
    url.hash = '';
    if (this.options.allowPrivateNetworks) return url.toString();
    if (url.protocol !== 'https:') throw badRequest('Webhook URLs must use https.');
    const host = hostOf(url);
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.local') ||
      (isIP(host) !== 0 && !isPublicAddress(host))
    ) {
      throw badRequest('Webhook URLs must point to a public address.');
    }
    return url.toString();
  }

  private async get(actor: Actor, id: string): Promise<WebhookView> {
    const { rows } = await this.db.query<WebhookRow>(`${SELECT_WEBHOOKS} WHERE w.id = $1 AND w.org_id = $2`, [
      id,
      actor.orgId,
    ]);
    if (!rows[0]) throw notFound('Webhook');
    return this.toView(rows[0]);
  }

  private async delivery(webhookId: string, deliveryId: string): Promise<DeliveryView> {
    const { rows } = await this.db.query<DeliveryRow>(
      'SELECT * FROM webhook_deliveries WHERE id = $1 AND webhook_id = $2',
      [deliveryId, webhookId],
    );
    if (!rows[0]) throw notFound('Delivery');
    return this.toDeliveryView(rows[0]);
  }

  private toView(row: WebhookRow): WebhookView {
    const overlap =
      row.previous_secret_expires_at && new Date(row.previous_secret_expires_at).getTime() > Date.now()
        ? iso(row.previous_secret_expires_at)
        : null;
    return {
      id: row.id,
      url: row.url,
      description: row.description,
      events: row.events,
      active: row.active,
      disabledReason: row.disabled_reason,
      previousSecretExpiresAt: overlap,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      createdBy: { id: row.created_by, name: row.creator_name },
      deliveries: {
        pending: row.pending,
        failedLastDay: row.failed_last_day,
        last:
          row.last_status && row.last_at
            ? { status: row.last_status, at: iso(row.last_at), responseStatus: row.last_response_status }
            : null,
      },
    };
  }

  private toDeliveryView(row: DeliveryRow): DeliveryView {
    let payload: unknown;
    try {
      payload = JSON.parse(row.body);
    } catch {
      payload = row.body;
    }
    return {
      id: row.id,
      eventType: row.event_type,
      status: row.status,
      attempts: row.attempts,
      responseStatus: row.response_status,
      durationMs: row.duration_ms,
      error: row.last_error,
      createdAt: iso(row.created_at),
      lastAttemptAt: isoOrNull(row.last_attempt_at),
      nextAttemptAt: row.status === 'pending' ? iso(row.next_attempt_at) : null,
      deliveredAt: isoOrNull(row.delivered_at),
      payload,
    };
  }
}
