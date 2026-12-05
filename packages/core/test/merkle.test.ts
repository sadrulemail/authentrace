import { describe, expect, it } from 'vitest';
import {
  buildMerkleTree,
  getMerkleProof,
  merkleLeaf,
  sha256Hex,
  verifyMerkleProof,
  type Hex,
} from '../src/index.js';

const hashes = (count: number): Hex[] => Array.from({ length: count }, (_, i) => sha256Hex(`event-${i}`));

describe('Merkle tree', () => {
  it('uses the hashed event hash as root of a single-leaf tree', () => {
    const [only] = hashes(1);
    const tree = buildMerkleTree([only!]);
    expect(tree.root).toBe(merkleLeaf(only!));
    expect(getMerkleProof(tree, 0)).toEqual([]);
    expect(verifyMerkleProof(only!, [], tree.root)).toBe(true);
  });

  it.each([2, 3, 4, 5, 7, 8, 13, 100])('proves every leaf of a %i-leaf tree', (count) => {
    const leaves = hashes(count);
    const tree = buildMerkleTree(leaves);
    leaves.forEach((hash, index) => {
      expect(verifyMerkleProof(hash, getMerkleProof(tree, index), tree.root)).toBe(true);
    });
  });

  it('rejects a proof for an event that is not in the tree', () => {
    const tree = buildMerkleTree(hashes(6));
    expect(verifyMerkleProof(sha256Hex('intruder'), getMerkleProof(tree, 2), tree.root)).toBe(false);
  });

  it('rejects a tampered proof', () => {
    const leaves = hashes(6);
    const tree = buildMerkleTree(leaves);
    const proof = getMerkleProof(tree, 4);
    proof[0] = sha256Hex('tampered');
    expect(verifyMerkleProof(leaves[4]!, proof, tree.root)).toBe(false);
  });

  it('changes the root when any event changes', () => {
    const leaves = hashes(5);
    const changed = [...leaves];
    changed[3] = sha256Hex('changed');
    expect(buildMerkleTree(leaves).root).not.toBe(buildMerkleTree(changed).root);
  });

  it('refuses empty trees, bad indexes and malformed leaves', () => {
    expect(() => buildMerkleTree([])).toThrow(RangeError);
    expect(() => getMerkleProof(buildMerkleTree(hashes(2)), 2)).toThrow(RangeError);
    expect(() => merkleLeaf('0x1234')).toThrow(TypeError);
  });

  // The Solidity test suite checks the same vector with OpenZeppelin's MerkleProof, which pins
  // the TypeScript and on-chain implementations to each other.
  it('matches the cross-implementation test vector', () => {
    const leaves = [sha256Hex('a'), sha256Hex('b'), sha256Hex('c')];
    const tree = buildMerkleTree(leaves);
    expect(tree.root).toBe('0x074e7e79ec6d8b64ed0de5b0f0044f461a3a5bb9a6e17af91bea4f2a285eca05');
    expect(getMerkleProof(tree, 0)).toEqual([
      '0x44d052ca287210b65c15c264a3e440afdacfc0b89767162282ecae00ccba52f7',
      '0x3cd6e2901da2e2b4e32d557ee0a9e0cf4b5905854c6520eaedc88fe1ad2f2d9f',
    ]);
    expect(getMerkleProof(tree, 2)).toEqual([
      '0xb6941c09978bcd65a3f08bd8d5b1814103b4d66c68e5756f63af6de43717bcea',
    ]);
  });
});
