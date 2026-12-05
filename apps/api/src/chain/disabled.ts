import type { ChainGateway } from './types.js';

const unavailable = () => Promise.reject(new Error('Blockchain anchoring is disabled (CHAIN_MODE=disabled)'));

/**
 * Used when CHAIN_MODE=disabled. Events are still hashed, signed, chained and grouped under
 * Merkle roots; the roots are simply not published to a blockchain.
 */
export const disabledChain: ChainGateway = {
  info: { mode: 'disabled', network: 'none', chainId: null, contractAddress: null, explorerUrl: null },
  anchorRoot: unavailable,
  findAnchor: unavailable,
  isAnchored: unavailable,
  publishRecall: unavailable,
};
