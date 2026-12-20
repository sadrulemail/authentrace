import { EMAIL_TOPIC_OF } from '@authentrace/core';
import type { Database, Queryable } from '../db/client.js';
import type { Mailer } from '../lib/mailer.js';
import type { Logger } from './util.js';
import { audienceOf, type Audience, type PlatformEvent } from './webhooks.js';

/** Waits after a failed attempt; the message is given up after the last one. */
const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 21_600];
/** A claimed message is not picked up again for this long, even if the process dies mid-send. */
const LEASE_SECONDS = 180;
const BATCH_SIZE = 20;
const RETENTION_DAYS = 30;
/** Consumers trigger some events without signing in: at most one email an hour per product. */
const QUIET_MINUTES = 60;

/** What an email says: a subject, one paragraph per line, and a button. */
export interface EmailContent {
  subject: string;
  lines: string[];
  action?: { label: string; url: string } | undefined;
}

interface OutgoingRow {
  id: string;
  to_address: string;
  subject: string;
  body: { lines: string[]; action?: EmailContent['action'] };
  attempts: number;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Names come from partners: keep them on one line. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export function renderEmail({ lines, action }: Pick<EmailContent, 'lines' | 'action'>, footer: string) {
  const text = [...lines, ...(action ? [`${action.label}: ${action.url}`] : []), '--', footer].join('\n\n');
  const paragraph = (line: string) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`;
  const button = action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:600">${escapeHtml(action.label)}</a></p>`
    : '';
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f8fafc;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#0f172a"><div style="max-width:560px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px"><p style="margin:0 0 20px;font-weight:700;color:#0f766e">AuthenTrace</p>${lines.map(paragraph).join('')}${button}<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e2e8f0;font-size:13px;color:#475569">${escapeHtml(footer)}</p></div></body></html>`;
  return { text, html };
}

const count = (value: unknown, noun: string) => `${value} ${noun}${value === 1 ? '' : 's'}`;

/** The email about a platform event. Consumers' own words stay in the portal: anyone can write them. */
function describe(event: PlatformEvent): { subject: string; lines: string[]; action: string } | null {
  const data = event.data as Record<string, never>;
  const text = (value: unknown) => oneLine(String(value ?? ''));
  const product = text(data.productName) || 'an unknown product';
  const party = (value: unknown) => text((value as { name?: string } | undefined)?.name);
  switch (event.type) {
    case 'lot.recalled':
      return {
        subject: `Recall: ${product}, lot ${text(data.lot)}`,
        lines: [
          `${party(data.recalledBy)} recalled lot ${text(data.lot)} of ${product}.`,
          `Reason: ${text(data.reason)}`,
          'Stop selling it. Units you hold can be returned to the manufacturer or decommissioned.',
        ],
        action: 'Open the lot',
      };
    case 'shipment.sent':
    case 'shipment.cancelled': {
      const goods = `${count(data.units, 'unit')} of ${text(data.summary)}`;
      const sent = event.type === 'shipment.sent';
      return {
        subject: sent ? `On its way from ${party(data.from)}` : `Shipment cancelled by ${party(data.from)}`,
        lines: [
          sent
            ? `${party(data.from)} shipped ${goods} to you.`
            : `${party(data.from)} cancelled the shipment of ${goods}. It will not arrive.`,
          ...(data.sscc ? [`Case or pallet: ${text(data.sscc)}`] : []),
          ...(data.reference ? [`Reference: ${text(data.reference)}`] : []),
          ...(sent
            ? ['Receive it in the portal when it arrives, so the next partner can trust its history.']
            : []),
        ],
        action: 'Open shipments',
      };
    }
    case 'report.created':
      return {
        subject: `Consumer report: ${product}`,
        lines: [
          `A consumer reported a problem with ${product} (reference ${text(data.reference)}).`,
          `Type: ${text(data.category).replaceAll('_', ' ')}`,
          'More reports on this product within the hour appear in the portal without another email.',
        ],
        action: 'Read the report',
      };
    case 'scan.flagged':
      return {
        subject: `Flagged scan: ${product}`,
        lines: [
          `A scan of ${product} was judged ${text(data.verdict)}.`,
          ...((data.reasons as Array<{ message: string }> | undefined) ?? [])
            .slice(0, 3)
            .map((reason) => text(reason.message)),
          // Only a lot that exists: the code itself is typed by whoever scans, and could hold a link.
          ...(data.lotId ? [`Lot: ${text(data.lot)}`] : []),
          ...(data.country ? [`Scanned in: ${text(data.country)}`] : []),
          'More flagged scans of this product within the hour appear in the portal without another email.',
        ],
        action: 'Open alerts',
      };
    default:
      return null;
  }
}

/**
 * Email for people: the platform events they chose, and messages about their own account. Like
 * webhooks, messages are written to an outbox in the transaction that makes the change and sent
 * by a background loop, so none is lost, or sent for a change that rolled back. Without an SMTP
 * server nothing is queued.
 */
export class EmailService {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<number> | null = null;
  private lastPruned = 0;

  constructor(
    private readonly db: Database,
    private readonly mailer: Mailer | null,
    private readonly options: { portalUrl: string; intervalSeconds: number },
    private readonly log: Logger,
  ) {}

  get enabled(): boolean {
    return this.mailer !== null;
  }

  // ---------------------------------------------------------------- queueing

  /** Queues an event for everyone who may see it and asked for emails about it. */
  async publish(db: Queryable, event: PlatformEvent, audience: Audience): Promise<void> {
    const topic = EMAIL_TOPIC_OF[event.type];
    const content = this.enabled && topic ? describe(event) : null;
    if (!content) return;
    const { data } = event;
    const quietKey =
      topic === 'flagged_scans' || topic === 'reports'
        ? `${topic}:${data.productName ? String(data.gtin) : 'unknown product'}`
        : null;
    const body = {
      lines: content.lines,
      action: {
        label: content.action,
        url: `${this.options.portalUrl}${event.portalPath ?? '/app'}`,
      },
    };
    await db.query(
      `INSERT INTO emails (user_id, to_address, topic, quiet_key, subject, body)
       SELECT u.id, u.email, $1, $2, $3, $4::jsonb
       FROM users u JOIN organizations o ON o.id = u.org_id
       WHERE u.active AND $1 = ANY (u.email_topics)
         AND (u.org_id = ANY ($5::uuid[]) OR ($6::boolean AND o.type IN ('platform', 'regulator')))
         AND ($2::text IS NULL OR NOT EXISTS (
           SELECT 1 FROM emails sent WHERE sent.user_id = u.id AND sent.quiet_key = $2
             AND sent.created_at > now() - make_interval(mins => $7::int)))`,
      [
        topic,
        quietKey,
        content.subject,
        JSON.stringify(body),
        await audienceOf(db, audience),
        !('orgIds' in audience),
        QUIET_MINUTES,
      ],
    );
  }

  /**
   * Queues a message about the user's own account. With `quietMinutes`, not when the same kind
   * went out that recently. Returns whether it was queued.
   */
  async sendToUser(
    user: { id: string; email: string },
    kind: string,
    content: EmailContent,
    options: { quietMinutes?: number; expiresInMinutes?: number } = {},
    db: Queryable = this.db,
  ): Promise<boolean> {
    if (!this.enabled) return false;
    const { rows } = await db.query(
      `INSERT INTO emails (user_id, to_address, topic, quiet_key, subject, body, expires_at)
       SELECT $1, $2, 'account', $3, $4, $5::jsonb, now() + make_interval(mins => $6::int)
       WHERE $7::int IS NULL OR NOT EXISTS (
         SELECT 1 FROM emails sent WHERE sent.user_id = $1 AND sent.quiet_key = $3
           AND sent.created_at > now() - make_interval(mins => $7::int))
       RETURNING id`,
      [
        user.id,
        user.email,
        `account:${kind}`,
        content.subject,
        JSON.stringify({ lines: content.lines, action: content.action }),
        options.expiresInMinutes ?? null,
        options.quietMinutes ?? null,
      ],
    );
    return rows.length > 0;
  }

  // ---------------------------------------------------------------- delivery

  start(): void {
    if (!this.enabled || this.options.intervalSeconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      this.dispatchDue().catch((error: unknown) => this.log.error({ err: error }, 'Sending email failed'));
    }, this.options.intervalSeconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
    this.mailer?.close();
  }

  /** Sends the messages that are due. Returns how many were attempted. */
  dispatchDue(): Promise<number> {
    this.inFlight ??= this.sendDue().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async sendDue(): Promise<number> {
    if (!this.mailer) return 0;
    await this.prune();
    // Claimed with a lease, so several API instances never send the same message at once.
    const { rows } = await this.db.query<OutgoingRow>(
      `UPDATE emails SET attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => $2::int)
       WHERE id IN (SELECT id FROM emails WHERE status = 'pending' AND next_attempt_at <= now()
                    ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, to_address, subject, body, attempts`,
      [BATCH_SIZE, LEASE_SECONDS],
    );
    for (const row of rows) await this.attempt(this.mailer, row);
    return rows.length;
  }

  private async attempt(mailer: Mailer, row: OutgoingRow): Promise<void> {
    const footer = row.body.action?.url.includes('#token=')
      ? 'You can ignore this email if you did not ask for it.'
      : `You choose which emails you get on your account page: ${this.options.portalUrl}/app/account`;
    try {
      await mailer.send({ to: row.to_address, subject: row.subject, ...renderEmail(row.body, footer) });
      // The text is not kept: a password link must not stay readable in the database.
      await this.db.query(
        `UPDATE emails SET status = 'sent', sent_at = now(), body = '{}', last_error = NULL WHERE id = $1`,
        [row.id],
      );
    } catch (error) {
      const delay = RETRY_DELAYS_SECONDS[row.attempts - 1];
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await this.db.query(
        `UPDATE emails SET last_error = $2, status = CASE WHEN $3::int IS NULL THEN 'failed' ELSE 'pending' END,
                body = CASE WHEN $3::int IS NULL THEN '{}'::jsonb ELSE body END,
                next_attempt_at = now() + make_interval(secs => COALESCE($3::int, 0))
         WHERE id = $1`,
        [row.id, reason, delay ?? null],
      );
      this.log.warn({ emailId: row.id, attempts: row.attempts, reason }, 'An email could not be sent');
    }
  }

  /** Gives up on messages that are out of date, and forgets finished ones after 30 days. */
  private async prune(): Promise<void> {
    await this.db.query(
      `UPDATE emails e SET status = 'failed', body = '{}', last_error = 'No longer needed'
       FROM users u WHERE u.id = e.user_id AND e.status = 'pending' AND (e.expires_at < now() OR NOT u.active)`,
    );
    if (Date.now() - this.lastPruned < 3_600_000) return;
    this.lastPruned = Date.now();
    await this.db.query(
      `DELETE FROM emails WHERE status <> 'pending' AND created_at < now() - make_interval(days => $1::int)`,
      [RETENTION_DAYS],
    );
  }
}
