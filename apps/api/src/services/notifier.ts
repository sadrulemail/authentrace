import type { Queryable } from '../db/client.js';
import type { EmailService } from './emails.js';
import type { Audience, PlatformEvent, WebhookService } from './webhooks.js';

/** Tells partners about a platform event: their systems by webhook, their people by email. */
export class Notifier {
  constructor(
    private readonly webhooks: WebhookService,
    private readonly emails: EmailService,
  ) {}

  /** Call it with the transaction that makes the change, so the messages exist exactly when it does. */
  async publish(db: Queryable, event: PlatformEvent, audience: Audience): Promise<void> {
    await this.webhooks.publish(db, event, audience);
    await this.emails.publish(db, event, audience);
  }
}
