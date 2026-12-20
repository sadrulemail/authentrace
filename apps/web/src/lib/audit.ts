import {
  canonicalize,
  computeEventHash,
  verifyEventSignature,
  verifyItemCode,
  verifyMerkleProof,
} from '@authentrace/core';
import type { LedgerEvent, VerifyResult } from './types';

export type CheckState = 'pass' | 'fail' | 'skip';

export interface BrowserAudit {
  /** The manufacturer's Ed25519 signature on this unit's code (from the QR code's `sig`). */
  codeSignature: CheckState;
  /** The key that signed the code also signed the unit's commissioning record. */
  manufacturerKey: CheckState;
  /** SHA-256 over the canonical JSON of every record equals its published hash. */
  hashes: CheckState;
  /** Every record carries a valid signature from the organisation that made it. */
  signatures: CheckState;
  /** Every signed record is about this very unit, and the page shows what the record says. */
  records: CheckState;
  /** Every anchored record's Merkle proof leads to its published root. */
  proofs: CheckState;
  events: number;
  anchoredEvents: number;
  onChainEvents: number;
}

/**
 * Whether the fields the page shows are the signed ones. The hash and the signature cover the
 * payload only, so a genuine record of another unit, or a genuine record with other values shown
 * next to it, would pass those two checks.
 */
function matchesRecord({ payload, ...shown }: LedgerEvent, code: VerifyResult['code']): boolean {
  return (
    payload.gtin === code.gtin &&
    payload.lot === code.lot &&
    payload.serials.includes(code.serial) &&
    shown.type === payload.type &&
    shown.actor.id === payload.actor.id &&
    (shown.recipient?.id ?? null) === (payload.recipient?.id ?? null) &&
    Date.parse(shown.occurredAt) === Date.parse(payload.occurredAt) &&
    canonicalize([shown.location, shown.data]) === canonicalize([payload.location, payload.data])
  );
}

/**
 * Repeats the platform's cryptographic checks in the browser, using only what the API returned
 * and the signature printed in the QR code. The server's word is not taken for any of it: a
 * tampered record, a forged signature or a wrong proof fails here even if the server says "valid".
 */
export function auditInBrowser(result: VerifyResult, signature: string | null): BrowserAudit {
  const { journey, manufacturer, code } = result;
  const check = (applicable: boolean, passes: () => boolean): CheckState => {
    if (!applicable) return 'skip';
    try {
      return passes() ? 'pass' : 'fail';
    } catch {
      return 'fail';
    }
  };

  // A record said to be anchored but sent without its proof fails the check instead of being skipped.
  const anchored = journey.filter((event) => event.anchor);
  const commissioned = journey.find((event) => event.type === 'commissioned');

  return {
    codeSignature: check(Boolean(signature && manufacturer), () =>
      verifyItemCode(code.gtin, code.lot, code.serial, signature!, manufacturer!.publicKey),
    ),
    manufacturerKey: check(
      Boolean(manufacturer && commissioned),
      () => commissioned!.payload.actor.publicKey === manufacturer!.publicKey,
    ),
    hashes: check(journey.length > 0, () =>
      journey.every((event) => computeEventHash(event.payload) === event.hash),
    ),
    signatures: check(journey.length > 0, () =>
      journey.every((event) =>
        verifyEventSignature(event.hash, event.signature, event.payload.actor.publicKey),
      ),
    ),
    records: check(journey.length > 0, () => journey.every((event) => matchesRecord(event, code))),
    proofs: check(anchored.length > 0, () =>
      anchored.every(
        (event) =>
          event.merkleProof !== null &&
          verifyMerkleProof(event.hash, event.merkleProof, event.anchor!.merkleRoot),
      ),
    ),
    events: journey.length,
    anchoredEvents: anchored.length,
    onChainEvents: anchored.filter((event) => event.anchor!.status === 'onchain').length,
  };
}
