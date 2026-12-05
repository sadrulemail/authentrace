import { describe, expect, it } from 'vitest';
import {
  computeEventHash,
  generateKeyPair,
  requiresCustody,
  signEventHash,
  verifyEventChain,
  ZERO_HASH,
  type EventPayload,
  type Hex,
  type SignedEvent,
} from '../src/index.js';

const manufacturer = generateKeyPair();
const distributor = generateKeyPair();

function makeEvent(
  prevHash: Hex,
  overrides: Partial<EventPayload>,
  secretKey: Hex,
  publicKey: Hex,
): SignedEvent {
  const payload: EventPayload = {
    v: 1,
    gtin: '09506000134352',
    lot: 'LOT-1',
    type: 'commissioned',
    actor: { id: 'org-1', name: 'Maker', publicKey },
    recipient: null,
    occurredAt: '2026-11-01T08:00:00.000Z',
    location: { name: 'Plant 1', country: 'BD', lat: 23.81, lng: 90.41 },
    data: {},
    serials: ['SN1', 'SN2'],
    prevHash,
    ...overrides,
  };
  const hash = computeEventHash(payload);
  return { payload, hash, signature: signEventHash(hash, secretKey) };
}

function buildChain(): SignedEvent[] {
  const first = makeEvent(ZERO_HASH, {}, manufacturer.secretKey, manufacturer.publicKey);
  const second = makeEvent(
    first.hash,
    {
      type: 'shipped',
      recipient: { id: 'org-2', name: 'Distributor' },
      occurredAt: '2026-11-02T08:00:00.000Z',
    },
    manufacturer.secretKey,
    manufacturer.publicKey,
  );
  const third = makeEvent(
    second.hash,
    {
      type: 'received',
      actor: { id: 'org-2', name: 'Distributor', publicKey: distributor.publicKey },
      occurredAt: '2026-11-03T08:00:00.000Z',
    },
    distributor.secretKey,
    distributor.publicKey,
  );
  return [first, second, third];
}

describe('event hash chain', () => {
  it('accepts an intact chain', () => {
    const chain = buildChain();
    expect(verifyEventChain(chain)).toEqual({
      valid: true,
      checked: 3,
      issues: [],
      headHash: chain[2]!.hash,
    });
  });

  it('detects an edited payload', () => {
    const chain = buildChain();
    chain[1] = { ...chain[1]!, payload: { ...chain[1]!.payload, occurredAt: '2026-11-05T08:00:00.000Z' } };
    const result = verifyEventChain(chain);
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual({ index: 1, hash: chain[1]!.hash, problem: 'hash_mismatch' });
  });

  it('detects a removed event', () => {
    const chain = buildChain();
    const result = verifyEventChain([chain[0]!, chain[2]!]);
    expect(result.issues).toContainEqual({ index: 1, hash: chain[2]!.hash, problem: 'broken_link' });
  });

  it('detects an event re-signed by someone else', () => {
    const chain = buildChain();
    const forger = generateKeyPair();
    chain[2] = { ...chain[2]!, signature: signEventHash(chain[2]!.hash, forger.secretKey) };
    expect(verifyEventChain(chain).issues).toContainEqual({
      index: 2,
      hash: chain[2]!.hash,
      problem: 'bad_signature',
    });
  });
});

describe('custody rules', () => {
  it('requires custody for physical handling but not for receipt or regulator inspection', () => {
    expect(requiresCustody('shipped', 'distributor')).toBe(true);
    expect(requiresCustody('sold', 'retailer')).toBe(true);
    expect(requiresCustody('received', 'retailer')).toBe(false);
    expect(requiresCustody('inspected', 'regulator')).toBe(false);
    expect(requiresCustody('inspected', 'distributor')).toBe(true);
  });
});
