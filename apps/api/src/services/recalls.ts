import { lotKey } from '@authentrace/core';
import type { ChainGateway } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import type { Logger } from './util.js';

/** Recalls published in one run. The rest follow with the next one. */
const BATCH = 20;

/**
 * Publishes recalls on-chain. A recall is in force on the platform as soon as it is recorded; the
 * on-chain notice follows, at once when the chain is reachable and with a later anchoring run
 * when it was not.
 */
export class RecallPublisher {
  constructor(
    private readonly db: Queryable,
    private readonly chain: ChainGateway,
    private readonly log: Logger,
  ) {}

  /** Publishes the recall of one lot, or of every lot still waiting. Returns how many went through. */
  async publishPending(lotId?: string): Promise<number> {
    if (this.chain.info.mode !== 'evm') return 0;
    const { rows } = await this.db.query<{ id: string; lot: string; reason: string; gtin: string }>(
      `SELECT b.id, b.lot, b.recall_reason AS reason, p.gtin
       FROM batches b JOIN products p ON p.id = b.product_id
       WHERE b.status = 'recalled' AND b.recall_tx_hash IS NULL AND ($1::uuid IS NULL OR b.id = $1::uuid)
       ORDER BY b.recalled_at LIMIT ${BATCH}`,
      [lotId ?? null],
    );
    let published = 0;
    for (const lot of rows) {
      try {
        const receipt = await this.chain.publishRecall(lotKey(lot.gtin, lot.lot), lot.reason);
        await this.db.query('UPDATE batches SET recall_tx_hash = $2 WHERE id = $1', [lot.id, receipt.txHash]);
        published += 1;
      } catch (error) {
        this.log.error(
          { err: error, lotId: lot.id },
          'Publishing a recall on-chain failed; the next anchoring run tries again',
        );
      }
    }
    return published;
  }
}
