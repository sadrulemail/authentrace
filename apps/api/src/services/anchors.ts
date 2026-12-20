import { buildMerkleTree, getMerkleProof, type Hex } from '@authentrace/core';
import { explorerTxUrl, type ChainGateway, type ChainReceipt } from '../chain/index.js';
import type { Database } from '../db/client.js';
import { notFound } from '../lib/errors.js';
import type { RecallPublisher } from './recalls.js';
import { iso, type Logger } from './util.js';

export interface AnchorView {
  id: string;
  merkleRoot: Hex;
  eventCount: number;
  firstSeq: number;
  lastSeq: number;
  status: 'onchain' | 'offchain';
  network: string;
  chainId: number | null;
  contractAddress: string | null;
  txHash: string | null;
  blockNumber: number | null;
  explorerTxUrl: string | null;
  createdAt: string;
}

interface AnchorRow {
  id: string;
  merkle_root: Hex;
  event_count: number;
  first_seq: number;
  last_seq: number;
  status: 'onchain' | 'offchain';
  network: string;
  chain_id: number | null;
  contract_address: string | null;
  tx_hash: string | null;
  block_number: number | null;
  created_at: Date;
}

/**
 * Periodically groups events that are not yet anchored under a Merkle root and publishes the root
 * on-chain (one transaction for up to ANCHOR_MAX_EVENTS events). Each event then stores its index
 * and proof, so anyone can verify it against the contract without trusting this server.
 *
 * Run the scheduler in one API instance only (ANCHOR_INTERVAL_SECONDS=0 disables it elsewhere).
 */
export class AnchorService {
  private inFlight: Promise<AnchorView | null> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Database,
    private readonly chain: ChainGateway,
    private readonly recalls: RecallPublisher,
    private readonly options: { maxEvents: number; intervalSeconds: number; publicApiUrl: string },
    private readonly log: Logger,
  ) {}

  /**
   * Anchors the oldest pending events, then publishes recalls that have not reached the chain
   * yet. Concurrent calls share one run.
   */
  anchorPending(): Promise<AnchorView | null> {
    this.inFlight ??= this.run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(): Promise<AnchorView | null> {
    const anchor = await this.anchorBatch();
    await this.recalls.publishPending();
    return anchor;
  }

  private async anchorBatch(): Promise<AnchorView | null> {
    const { rows: pending } = await this.db.query<{ id: string; seq: number; hash: Hex }>(
      'SELECT id, seq, hash FROM events WHERE anchor_id IS NULL ORDER BY seq LIMIT $1',
      [this.options.maxEvents],
    );
    if (pending.length === 0) return null;
    const tree = buildMerkleTree(pending.map((event) => event.hash));

    let receipt: ChainReceipt | null = null;
    if (this.chain.info.mode === 'evm') {
      // A previous run may have reached the chain but not the database: reuse its transaction.
      receipt =
        (await this.chain.findAnchor(tree.root)) ??
        (await this.chain.anchorRoot(
          tree.root,
          pending.length,
          `${this.options.publicApiUrl}/v1/public/anchors/${tree.root}`,
        ));
    }

    const anchor = await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<AnchorRow>(
        `INSERT INTO anchors (merkle_root, event_count, first_seq, last_seq, status, network, chain_id,
                              contract_address, tx_hash, block_number)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [
          tree.root,
          pending.length,
          pending[0]!.seq,
          pending[pending.length - 1]!.seq,
          receipt ? 'onchain' : 'offchain',
          this.chain.info.network,
          this.chain.info.chainId,
          this.chain.info.contractAddress,
          receipt?.txHash ?? null,
          receipt?.blockNumber ?? null,
        ],
      );
      const row = rows[0]!;
      await tx.query(
        `UPDATE events AS e SET anchor_id = $1, merkle_index = u.idx, merkle_proof = u.proof::jsonb
         FROM unnest($2::uuid[], $3::int[], $4::text[]) AS u(id, idx, proof)
         WHERE e.id = u.id AND e.anchor_id IS NULL`,
        [
          row.id,
          pending.map((event) => event.id),
          pending.map((_, index) => index),
          pending.map((_, index) => JSON.stringify(getMerkleProof(tree, index))),
        ],
      );
      return row;
    });
    this.log.info(
      { root: tree.root, events: pending.length, txHash: receipt?.txHash },
      receipt ? 'Anchored events on-chain' : 'Sealed events under a Merkle root (chain disabled)',
    );
    return this.toView(anchor);
  }

  start(): void {
    if (this.options.intervalSeconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      this.anchorPending().catch((error: unknown) => this.log.error({ err: error }, 'Anchoring failed'));
    }, this.options.intervalSeconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
  }

  async list(page: { limit: number; offset: number }) {
    const { rows } = await this.db.query<AnchorRow>(
      'SELECT * FROM anchors ORDER BY created_at DESC LIMIT $1 OFFSET $2',
      [page.limit, page.offset],
    );
    const { rows: totals } = await this.db.query<{ anchors: number; pending: number }>(
      `SELECT (SELECT count(*)::int FROM anchors) AS anchors,
              (SELECT count(*)::int FROM events WHERE anchor_id IS NULL) AS pending`,
    );
    return {
      total: totals[0]?.anchors ?? 0,
      pendingEvents: totals[0]?.pending ?? 0,
      chain: this.chain.info,
      anchors: rows.map((row) => this.toView(row)),
    };
  }

  /** Public: everything a third party needs to rebuild the tree and check the root on-chain. */
  async publicAnchor(root: string) {
    const { rows } = await this.db.query<AnchorRow>('SELECT * FROM anchors WHERE merkle_root = $1', [
      root.toLowerCase(),
    ]);
    if (!rows[0]) throw notFound('Anchor');
    const { rows: events } = await this.db.query<{ hash: Hex }>(
      'SELECT hash FROM events WHERE anchor_id = $1 ORDER BY merkle_index',
      [rows[0].id],
    );
    return {
      ...this.toView(rows[0]),
      leafScheme: 'leaf = keccak256(eventHash); node = keccak256(sorted(a, b))',
      eventHashes: events.map((event) => event.hash),
    };
  }

  private toView(row: AnchorRow): AnchorView {
    return {
      id: row.id,
      merkleRoot: row.merkle_root,
      eventCount: row.event_count,
      firstSeq: row.first_seq,
      lastSeq: row.last_seq,
      status: row.status,
      network: row.network,
      chainId: row.chain_id,
      contractAddress: row.contract_address,
      txHash: row.tx_hash,
      blockNumber: row.block_number,
      explorerTxUrl: explorerTxUrl(this.chain.info, row.tx_hash, row.chain_id),
      createdAt: iso(row.created_at),
    };
  }
}
