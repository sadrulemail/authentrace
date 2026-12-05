// Deploys AuthenticityRegistry to the chain configured in .env and prints the address:
//   pnpm deploy:registry                          (CHAIN_RPC_URL, CHAIN_ID, CHAIN_PRIVATE_KEY)
//   REGISTRY_ADMIN=0x... pnpm deploy:registry     (hand the admin role to a multisig instead of the deployer)
// The deployer key becomes the operator (anchoring and recalls): use the same key as the API.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, defineChain, http, isAddress, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { registryAbi, registryBytecode } from '../chain/registry-artifact.js';

const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const rpcUrl = process.env.CHAIN_RPC_URL ?? 'http://127.0.0.1:8545';
const chainId = Number(process.env.CHAIN_ID ?? 31337);
const privateKey = process.env.CHAIN_PRIVATE_KEY as `0x${string}` | undefined;
if (!privateKey) throw new Error('Set CHAIN_PRIVATE_KEY to the deployer key');

const account = privateKeyToAccount(privateKey);
const admin = (process.env.REGISTRY_ADMIN ?? account.address) as Address;
if (!isAddress(admin)) throw new Error('REGISTRY_ADMIN is not an address');

const chain = defineChain({
  id: chainId,
  name: process.env.CHAIN_NAME ?? `chain-${chainId}`,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});
const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
const walletClient = createWalletClient({ chain, transport: http(rpcUrl), account });

console.log(`Deploying AuthenticityRegistry to chain ${chainId} from ${account.address} (admin ${admin})...`);
const hash = await walletClient.deployContract({
  abi: registryAbi,
  bytecode: registryBytecode,
  args: [admin, account.address],
});
const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (!receipt.contractAddress) throw new Error(`Deployment failed (tx ${hash})`);

console.log(`\nDeployed in block ${receipt.blockNumber} (tx ${hash}). Add to .env:\n`);
console.log(`CHAIN_MODE=evm`);
console.log(`REGISTRY_ADDRESS=${receipt.contractAddress}`);
