import {
  buildMerkleTree,
  computeEventHash,
  generateKeyPair,
  getMerkleProof,
  signEventHash,
  signItemCode,
  ZERO_HASH,
  type EventPayload,
  type EventType,
  type Hex,
  type KeyPair,
  type OrgType,
} from '@authentrace/core';
import { describe, expect, it } from 'vitest';
import { auditInBrowser } from './audit';
import type { LedgerEvent, VerifyResult } from './types';

const GTIN = '00200001000010';
const LOT = 'NPC-2611A';
const SERIAL = 'SN000001';

interface Org {
  id: string;
  name: string;
  type: OrgType;
  keys: KeyPair;
}

const maker: Org = {
  id: 'org-maker',
  name: 'Riverstone Pharma',
  type: 'manufacturer',
  keys: generateKeyPair(),
};
const distributor: Org = {
  id: 'org-dist',
  name: 'Delta Distribution',
  type: 'distributor',
  keys: generateKeyPair(),
};

/** Builds a signed, hash-chained journey the way the API does, with the first `anchored` events in one Merkle batch. */
function journey(anchored: number): LedgerEvent[] {
  const steps: Array<{ type: EventType; actor: Org; recipient: Org | null; data: EventPayload['data'] }> = [
    { type: 'commissioned', actor: maker, recipient: null, data: {} },
    { type: 'shipped', actor: maker, recipient: distributor, data: { temperatureC: 5 } },
    { type: 'received', actor: distributor, recipient: null, data: { temperatureC: 6 } },
  ];
  let prevHash: Hex = ZERO_HASH;
  const events = steps.map((step, index): LedgerEvent => {
    const payload: EventPayload = {
      v: 1,
      gtin: GTIN,
      lot: LOT,
      type: step.type,
      actor: { id: step.actor.id, name: step.actor.name, publicKey: step.actor.keys.publicKey },
      recipient: step.recipient ? { id: step.recipient.id, name: step.recipient.name } : null,
      occurredAt: new Date(Date.UTC(2026, 10, 1 + index)).toISOString(),
      location: null,
      data: step.data,
      serials: [SERIAL],
      prevHash,
    };
    const hash = computeEventHash(payload);
    prevHash = hash;
    return {
      id: `event-${index}`,
      seq: index + 1,
      type: step.type,
      occurredAt: payload.occurredAt,
      recordedAt: payload.occurredAt,
      actor: {
        id: step.actor.id,
        name: step.actor.name,
        type: step.actor.type,
        publicKey: step.actor.keys.publicKey,
      },
      recipient: step.recipient
        ? { id: step.recipient.id, name: step.recipient.name, type: step.recipient.type }
        : null,
      itemCount: 1,
      location: null,
      data: step.data as LedgerEvent['data'],
      hash,
      prevHash: payload.prevHash,
      signature: signEventHash(hash, step.actor.keys.secretKey),
      payload,
      merkleProof: null,
      anchor: null,
    };
  });

  if (anchored === 0) return events;
  const tree = buildMerkleTree(events.slice(0, anchored).map((event) => event.hash));
  events.slice(0, anchored).forEach((event, index) => {
    event.merkleProof = getMerkleProof(tree, index);
    event.anchor = {
      id: 'anchor-1',
      merkleRoot: tree.root,
      status: 'onchain',
      network: 'anvil',
      chainId: 31337,
      contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      txHash: `0x${'ab'.repeat(32)}`,
      blockNumber: 7,
      explorerTxUrl: null,
      anchoredAt: '2026-11-04T00:00:00.000Z',
    };
  });
  return events;
}

function result(events: LedgerEvent[], manufacturerKey: Hex = maker.keys.publicKey): VerifyResult {
  return {
    verdict: 'authentic',
    label: 'Authentic',
    summary: '',
    reasons: [],
    scans: { totalScans: 1, distinctDevices: 1, firstScannedAt: null, previousScansOnThisDevice: 0 },
    code: { gtin: GTIN, lot: LOT, serial: SERIAL, signature: 'valid' },
    product: null,
    manufacturer: {
      id: maker.id,
      name: maker.name,
      country: 'BD',
      publicKey: manufacturerKey,
      fingerprint: '',
    },
    lot: null,
    item: null,
    journey: events,
    integrity: null,
    chain: { mode: 'evm', network: 'anvil', chainId: 31337, contractAddress: null },
    checkedAt: '2026-11-05T00:00:00.000Z',
  };
}

const genuineSignature = signItemCode(GTIN, LOT, SERIAL, maker.keys.secretKey);

describe('auditInBrowser', () => {
  it('passes every check for a genuine, anchored journey', () => {
    const audit = auditInBrowser(result(journey(2)), genuineSignature);
    expect(audit).toEqual({
      codeSignature: 'pass',
      manufacturerKey: 'pass',
      hashes: 'pass',
      signatures: 'pass',
      records: 'pass',
      proofs: 'pass',
      events: 3,
      anchoredEvents: 2,
      onChainEvents: 2,
    });
  });

  it('detects a record edited after it was signed', () => {
    const events = journey(2);
    events[1]!.payload = { ...events[1]!.payload, data: { temperatureC: 25 } };
    const audit = auditInBrowser(result(events), genuineSignature);
    expect(audit.hashes).toBe('fail');
    expect(audit.signatures).toBe('pass');
  });

  it('detects a record re-hashed and re-signed by someone else', () => {
    const events = journey(2);
    const forger = generateKeyPair();
    const payload = { ...events[2]!.payload, data: { temperatureC: 4 } };
    events[2]!.payload = payload;
    events[2]!.hash = computeEventHash(payload);
    events[2]!.signature = signEventHash(events[2]!.hash, forger.secretKey);
    const audit = auditInBrowser(result(events), genuineSignature);
    expect(audit.hashes).toBe('pass');
    expect(audit.signatures).toBe('fail');
  });

  it('detects a QR code signed with a key other than the manufacturer’s', () => {
    const forged = signItemCode(GTIN, LOT, SERIAL, generateKeyPair().secretKey);
    expect(auditInBrowser(result(journey(2)), forged).codeSignature).toBe('fail');
    expect(auditInBrowser(result(journey(2)), 'not-a-signature').codeSignature).toBe('fail');
  });

  it('detects a code copied onto another serial', () => {
    const otherSerial = signItemCode(GTIN, LOT, 'SN000002', maker.keys.secretKey);
    expect(auditInBrowser(result(journey(2)), otherSerial).codeSignature).toBe('fail');
  });

  it('detects a manufacturer key that did not commission the unit', () => {
    const audit = auditInBrowser(result(journey(2), generateKeyPair().publicKey), genuineSignature);
    expect(audit.manufacturerKey).toBe('fail');
    expect(audit.codeSignature).toBe('fail');
  });

  it('detects a Merkle proof that does not lead to the published root', () => {
    const events = journey(2);
    events[0]!.anchor = { ...events[0]!.anchor!, merkleRoot: `0x${'11'.repeat(32)}` };
    expect(auditInBrowser(result(events), genuineSignature).proofs).toBe('fail');
  });

  it('detects genuine records of another unit', () => {
    const answer = result(journey(2));
    answer.code = { ...answer.code, serial: 'SN000002' };
    const audit = auditInBrowser(answer, signItemCode(GTIN, LOT, 'SN000002', maker.keys.secretKey));
    expect(audit).toMatchObject({ codeSignature: 'pass', hashes: 'pass', signatures: 'pass' });
    expect(audit.records).toBe('fail');
  });

  it('detects a record shown with other values than the signed ones', () => {
    const shown = (change: (event: LedgerEvent) => void) => {
      const events = journey(2);
      change(events[2]!);
      return auditInBrowser(result(events), genuineSignature).records;
    };
    expect(shown((event) => (event.type = 'sold'))).toBe('fail');
    expect(shown((event) => (event.data = { temperatureC: 4 }))).toBe('fail');
    expect(shown((event) => (event.occurredAt = '2026-11-09T00:00:00.000Z'))).toBe('fail');
    expect(shown((event) => (event.actor = { ...event.actor, id: 'org-other' }))).toBe('fail');
    expect(shown((event) => (event.location = { name: 'Elsewhere', country: 'BD' }))).toBe('fail');
    expect(shown((event) => (event.actor = { ...event.actor, name: 'Renamed since' }))).toBe('pass');
  });

  it('does not skip an anchored record that arrives without its proof', () => {
    const events = journey(2);
    events[1]!.merkleProof = null;
    const audit = auditInBrowser(result(events), genuineSignature);
    expect(audit.proofs).toBe('fail');
    expect(audit.anchoredEvents).toBe(2);
  });

  it('skips the checks that do not apply', () => {
    const audit = auditInBrowser(result(journey(0)), null);
    expect(audit.codeSignature).toBe('skip');
    expect(audit.proofs).toBe('skip');
    expect(audit.anchoredEvents).toBe(0);
    expect(auditInBrowser(result([]), null)).toMatchObject({
      hashes: 'skip',
      signatures: 'skip',
      manufacturerKey: 'skip',
    });
  });
});
