import type { Hex } from '@authentrace/core';

export interface ChainInfo {
  mode: 'disabled' | 'evm';
  network: string;
  chainId: number | null;
  contractAddress: Hex | null;
  explorerUrl: string | null;
}

export interface ChainReceipt {
  txHash: Hex;
  blockNumber: number;
}

/** What the platform needs from a blockchain: anchoring Merkle roots and publishing recalls. */
export interface ChainGateway {
  readonly info: ChainInfo;
  anchorRoot(root: Hex, eventCount: number, metadataUri: string): Promise<ChainReceipt>;
  /** The transaction that anchored `root`, or null if it was never anchored. */
  findAnchor(root: Hex): Promise<ChainReceipt | null>;
  isAnchored(root: Hex): Promise<boolean>;
  publishRecall(lotKey: Hex, reason: string): Promise<ChainReceipt>;
}

export function explorerTxUrl(info: ChainInfo, txHash: string | null, chainId: number | null): string | null {
  if (!txHash || !info.explorerUrl || chainId !== info.chainId) return null;
  return `${info.explorerUrl}/tx/${txHash}`;
}
