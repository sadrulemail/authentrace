import { computeEventHash, verifyEventSignature, verifyItemCode, verifyMerkleProof } from '@authentrace/core';
import type { VerifyResult } from './types';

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
  /** Every anchored record's Merkle proof leads to its published root. */
  proofs: CheckState;
  events: number;
  anchoredEvents: number;
  onChainEvents: number;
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

  const anchored = journey.filter((event) => event.anchor && event.merkleProof);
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
    proofs: check(anchored.length > 0, () =>
      anchored.every((event) => verifyMerkleProof(event.hash, event.merkleProof!, event.anchor!.merkleRoot)),
    ),
    events: journey.length,
    anchoredEvents: anchored.length,
    onChainEvents: anchored.filter((event) => event.anchor!.status === 'onchain').length,
  };
}
