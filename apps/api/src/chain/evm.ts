import type { Hex } from '@authentrace/core';
import { createPublicClient, createWalletClient, defineChain, http, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { serialQueue } from '../lib/serial-queue.js';
import type { SettingsStore } from '../lib/settings.js';
import { registryAbi, registryBytecode } from './registry-artifact.js';
import type { ChainGateway, ChainReceipt } from './types.js';

export interface EvmChainOptions {
  rpcUrl: string;
  chainId: number;
  chainName: string;
  privateKey: Hex;
  registryAddress?: Hex | undefined;
  autoDeploy: boolean;
  explorerUrl?: string | undefined;
  settings: SettingsStore;
  log: { info: (message: string) => void };
}

/**
 * Talks to the AuthenticityRegistry contract on any EVM chain (Anvil locally, a testnet or
 * mainnet in production). With `autoDeploy`, a registry is deployed on first start and its
 * address remembered, which keeps local development to a single command.
 */
export async function createEvmChain(options: EvmChainOptions): Promise<ChainGateway> {
  const chain = defineChain({
    id: options.chainId,
    name: options.chainName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [options.rpcUrl] } },
  });
  const account = privateKeyToAccount(options.privateKey);
  const transport = http(options.rpcUrl);
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ chain, transport, account });

  const actualChainId = await publicClient.getChainId();
  if (actualChainId !== options.chainId) {
    throw new Error(`CHAIN_ID is ${options.chainId} but the RPC endpoint serves chain ${actualChainId}`);
  }

  const hasCode = async (address: Address) => {
    const code = await publicClient.getCode({ address });
    return code !== undefined && code !== '0x';
  };

  const confirm = async (hash: Hex): Promise<ChainReceipt> => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
    return { txHash: hash, blockNumber: Number(receipt.blockNumber) };
  };

  const settingsKey = `registry_address:${options.chainId}`;
  let address: Address;
  if (options.registryAddress) {
    if (!(await hasCode(options.registryAddress))) {
      throw new Error(
        `No contract at REGISTRY_ADDRESS ${options.registryAddress} on chain ${options.chainId}`,
      );
    }
    address = options.registryAddress;
  } else {
    const remembered = (await options.settings.get(settingsKey)) as Address | null;
    if (remembered && (await hasCode(remembered))) {
      address = remembered;
    } else {
      const hash = await walletClient.deployContract({
        abi: registryAbi,
        bytecode: registryBytecode,
        args: [account.address, account.address],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt.contractAddress) throw new Error('Registry deployment did not return an address');
      address = receipt.contractAddress;
      await options.settings.set(settingsKey, address);
      options.log.info(`Deployed AuthenticityRegistry at ${address} on chain ${options.chainId}`);
    }
  }

  const findLog = async (eventName: 'RootAnchored' | 'LotRecalled', key: Hex) => {
    const logs =
      eventName === 'RootAnchored'
        ? await publicClient.getContractEvents({
            address,
            abi: registryAbi,
            eventName,
            args: { root: key },
            fromBlock: 0n,
          })
        : await publicClient.getContractEvents({
            address,
            abi: registryAbi,
            eventName,
            args: { lotKey: key },
            fromBlock: 0n,
          });
    const log = logs[0];
    return log ? { txHash: log.transactionHash, blockNumber: Number(log.blockNumber) } : null;
  };

  const isAnchored = (root: Hex) =>
    publicClient.readContract({ address, abi: registryAbi, functionName: 'isAnchored', args: [root] });

  // Anchoring and recalls share one account. Sent at the same time they would take the same nonce
  // and one of them would be refused, so each transaction waits for the one before it.
  const inTurn = serialQueue();

  return {
    info: {
      mode: 'evm',
      network: options.chainName,
      chainId: options.chainId,
      contractAddress: address.toLowerCase() as Hex,
      explorerUrl: options.explorerUrl ?? null,
    },
    anchorRoot: (root, eventCount, metadataUri) =>
      inTurn(async () =>
        confirm(
          await walletClient.writeContract({
            address,
            abi: registryAbi,
            functionName: 'anchor',
            args: [root, eventCount, metadataUri],
          }),
        ),
      ),
    async findAnchor(root) {
      return (await isAnchored(root)) ? findLog('RootAnchored', root) : null;
    },
    isAnchored,
    publishRecall: (lotKey, reason) =>
      inTurn(async () => {
        const recalled = await publicClient.readContract({
          address,
          abi: registryAbi,
          functionName: 'isRecalled',
          args: [lotKey],
        });
        if (recalled) {
          const existing = await findLog('LotRecalled', lotKey);
          if (existing) return existing;
        }
        return confirm(
          await walletClient.writeContract({
            address,
            abi: registryAbi,
            functionName: 'recall',
            args: [lotKey, reason],
          }),
        );
      }),
  };
}
