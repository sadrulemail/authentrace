import type { Config } from '../config.js';
import type { SettingsStore } from '../lib/settings.js';
import { disabledChain } from './disabled.js';
import { createEvmChain } from './evm.js';
import type { ChainGateway } from './types.js';

export type { ChainGateway, ChainInfo, ChainReceipt } from './types.js';
export { explorerTxUrl } from './types.js';

export async function createChainGateway(
  config: Config,
  settings: SettingsStore,
  log: { info: (message: string) => void },
): Promise<ChainGateway> {
  if (config.chain.mode === 'disabled') return disabledChain;
  return createEvmChain({
    rpcUrl: config.chain.rpcUrl,
    chainId: config.chain.chainId,
    chainName: config.chain.chainName,
    // loadConfig guarantees a key when CHAIN_MODE=evm.
    privateKey: config.chain.privateKey!,
    registryAddress: config.chain.registryAddress,
    autoDeploy: config.chain.autoDeploy,
    explorerUrl: config.chain.explorerUrl,
    settings,
    log,
  });
}
