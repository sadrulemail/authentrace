import {
  computeEventHash,
  signEventHash,
  type EventLocation,
  type EventPayload,
  type EventType,
  type Hex,
  type JsonObject,
  type OrgType,
} from '@authentrace/core';
import { explorerTxUrl, type ChainInfo } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import { notFound } from '../lib/errors.js';
import type { Signer } from './organizations.js';
import { iso } from './util.js';

/** A lot row locked `FOR UPDATE` for the duration of a transaction, with its current chain head. */
export interface LockedLot {
  id: string;
  gtin: string;
  lot: string;
  status: 'active' | 'recalled';
  manufacturerId: string;
  /** Dates `YYYY-MM-DD`. */
  manufacturedOn: string;
  expiresOn: string | null;
  headHash: Hex;
}

export interface AppendEventInput {
  lot: LockedLot;
  type: EventType;
  actor: Signer;
  recipient: { id: string; name: string } | null;
  occurredAt: string;
  location: EventLocation | null;
  data: JsonObject;
  items: ReadonlyArray<{ id: string; serial: string }>;
  recordedBy: string | null;
}

export interface AnchorRef {
  id: string;
  merkleRoot: Hex;
  status: 'onchain' | 'offchain';
  network: string;
  chainId: number | null;
  contractAddress: string | null;
  txHash: string | null;
  blockNumber: number | null;
  explorerTxUrl: string | null;
  anchoredAt: string;
}

export interface EventView {
  id: string;
  seq: number;
  type: EventType;
  occurredAt: string;
  recordedAt: string;
  actor: { id: string; name: string; type: OrgType; publicKey: Hex };
  recipient: { id: string; name: string; type: OrgType } | null;
  itemCount: number;
  location: EventLocation | null;
  data: JsonObject;
  hash: Hex;
  prevHash: Hex;
  signature: Hex;
  payload: EventPayload;
  merkleProof: Hex[] | null;
  anchor: AnchorRef | null;
}

interface EventRow {
  id: string;
  seq: number;
  created_at: Date;
  payload: EventPayload;
  hash: Hex;
  prev_hash: Hex;
  signature: Hex;
  merkle_proof: Hex[] | null;
  actor_id: string;
  actor_name: string;
  actor_type: OrgType;
  actor_public_key: Hex;
  recipient_id: string | null;
  recipient_name: string | null;
  recipient_type: OrgType | null;
  anchor_id: string | null;
  merkle_root: Hex | null;
  anchor_status: 'onchain' | 'offchain' | null;
  network: string | null;
  chain_id: number | null;
  contract_address: string | null;
  tx_hash: string | null;
  block_number: number | null;
  anchored_at: Date | null;
}

// The parties come from the signed payload, not from the event's own columns: those are copies for
// searching, and only the payload is covered by the hash and the signature.
const EVENT_SELECT = `
  SELECT e.id, e.seq, e.created_at, e.payload, e.hash, e.prev_hash,
         e.signature, e.merkle_proof,
         ao.id AS actor_id, ao.name AS actor_name, ao.type AS actor_type, ao.public_key AS actor_public_key,
         ro.id AS recipient_id, ro.name AS recipient_name, ro.type AS recipient_type,
         a.id AS anchor_id, a.merkle_root, a.status AS anchor_status, a.network, a.chain_id,
         a.contract_address, a.tx_hash, a.block_number, a.created_at AS anchored_at
  FROM events e
  JOIN organizations ao ON ao.id = (e.payload -> 'actor' ->> 'id')::uuid
  LEFT JOIN organizations ro ON ro.id = (e.payload -> 'recipient' ->> 'id')::uuid
  LEFT JOIN anchors a ON a.id = e.anchor_id`;

/**
 * Writes and reads the supply chain ledger. Every event's payload names the previous event of
 * its lot (`prevHash`), is hashed over its canonical JSON form and signed with the acting
 * organisation's Ed25519 key. Callers must hold the lot row lock while appending.
 */
export class EventLedger {
  constructor(private readonly chain: ChainInfo) {}

  async append(tx: Queryable, input: AppendEventInput): Promise<{ id: string; hash: Hex }> {
    const payload: EventPayload = {
      v: 1,
      gtin: input.lot.gtin,
      lot: input.lot.lot,
      type: input.type,
      actor: { id: input.actor.id, name: input.actor.name, publicKey: input.actor.publicKey },
      recipient: input.recipient,
      occurredAt: input.occurredAt,
      location: input.location,
      data: input.data,
      serials: input.items.map((item) => item.serial).sort(),
      prevHash: input.lot.headHash,
    };
    const hash = computeEventHash(payload);
    const signature = signEventHash(hash, input.actor.secretKey);

    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO events (batch_id, type, actor_org_id, recipient_org_id, recorded_by, occurred_at, item_count,
                           payload, hash, prev_hash, signature)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11) RETURNING id`,
      [
        input.lot.id,
        input.type,
        input.actor.id,
        input.recipient?.id ?? null,
        input.recordedBy,
        input.occurredAt,
        input.items.length,
        JSON.stringify(payload),
        hash,
        payload.prevHash,
        signature,
      ],
    );
    const id = rows[0]!.id;
    await tx.query('INSERT INTO event_items (event_id, item_id) SELECT $1, unnest($2::uuid[])', [
      id,
      input.items.map((item) => item.id),
    ]);
    await tx.query('UPDATE batches SET head_hash = $2, event_count = event_count + 1 WHERE id = $1', [
      input.lot.id,
      hash,
    ]);
    // Keep the in-transaction view current so several events can be appended in one transaction.
    input.lot.headHash = hash;
    return { id, hash };
  }

  async get(db: Queryable, eventId: string): Promise<EventView> {
    const { rows } = await db.query<EventRow>(`${EVENT_SELECT} WHERE e.id = $1`, [eventId]);
    if (!rows[0]) throw notFound('Event');
    return this.toView(rows[0]);
  }

  async listForLot(db: Queryable, lotId: string): Promise<EventView[]> {
    const { rows } = await db.query<EventRow>(`${EVENT_SELECT} WHERE e.batch_id = $1 ORDER BY e.seq`, [
      lotId,
    ]);
    return rows.map((row) => this.toView(row));
  }

  /**
   * Hashes of events whose searchable columns or unit links no longer say what the signed payload
   * says. The hash chain covers the payload only, so this is what catches a relabelled event.
   */
  async mismatches(db: Queryable, lotId: string): Promise<Hex[]> {
    const { rows } = await db.query<{ hash: Hex }>(
      `SELECT e.hash FROM events e
       JOIN batches b ON b.id = e.batch_id
       JOIN products p ON p.id = b.product_id
       WHERE e.batch_id = $1 AND (
         e.type IS DISTINCT FROM e.payload ->> 'type'
         OR e.payload ->> 'gtin' IS DISTINCT FROM p.gtin::text
         OR e.payload ->> 'lot' IS DISTINCT FROM b.lot
         OR e.actor_org_id::text IS DISTINCT FROM e.payload -> 'actor' ->> 'id'
         OR e.recipient_org_id::text IS DISTINCT FROM e.payload -> 'recipient' ->> 'id'
         OR e.occurred_at IS DISTINCT FROM (e.payload ->> 'occurredAt')::timestamptz
         OR e.prev_hash IS DISTINCT FROM e.payload ->> 'prevHash'
         OR e.item_count <> jsonb_array_length(e.payload -> 'serials')
         OR e.item_count <> (SELECT count(*) FROM event_items ei WHERE ei.event_id = e.id)
         OR EXISTS (
           SELECT i.serial FROM event_items ei JOIN items i ON i.id = ei.item_id
           WHERE ei.event_id = e.id AND i.batch_id = e.batch_id
           EXCEPT SELECT jsonb_array_elements_text(e.payload -> 'serials'))
       ) ORDER BY e.seq`,
      [lotId],
    );
    return rows.map((row) => row.hash);
  }

  async listForItem(db: Queryable, itemId: string): Promise<EventView[]> {
    const { rows } = await db.query<EventRow>(
      `${EVENT_SELECT} JOIN event_items ei ON ei.event_id = e.id WHERE ei.item_id = $1 ORDER BY e.seq`,
      [itemId],
    );
    return rows.map((row) => this.toView(row));
  }

  private toView(row: EventRow): EventView {
    return {
      id: row.id,
      seq: row.seq,
      type: row.payload.type,
      occurredAt: row.payload.occurredAt,
      recordedAt: iso(row.created_at),
      actor: {
        id: row.actor_id,
        name: row.actor_name,
        type: row.actor_type,
        publicKey: row.actor_public_key,
      },
      recipient:
        row.recipient_id && row.recipient_name && row.recipient_type
          ? { id: row.recipient_id, name: row.recipient_name, type: row.recipient_type }
          : null,
      itemCount: row.payload.serials.length,
      location: row.payload.location,
      data: row.payload.data,
      hash: row.hash,
      prevHash: row.prev_hash,
      signature: row.signature,
      payload: row.payload,
      merkleProof: row.merkle_proof,
      anchor:
        row.anchor_id && row.merkle_root && row.anchor_status && row.network && row.anchored_at
          ? {
              id: row.anchor_id,
              merkleRoot: row.merkle_root,
              status: row.anchor_status,
              network: row.network,
              chainId: row.chain_id,
              contractAddress: row.contract_address,
              txHash: row.tx_hash,
              blockNumber: row.block_number,
              explorerTxUrl: explorerTxUrl(this.chain, row.tx_hash, row.chain_id),
              anchoredAt: iso(row.anchored_at),
            }
          : null,
    };
  }
}
