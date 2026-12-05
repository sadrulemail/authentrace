// Starts a local Anvil node for development (chain id 31337, instant mining).
import { spawn } from 'node:child_process';
import { foundryBin } from './foundry.mjs';

const args = ['--chain-id', '31337', '--port', process.env.ANVIL_PORT ?? '8545'];
if (process.env.ANVIL_STATE) args.push('--state', process.env.ANVIL_STATE);

console.log(`anvil ${args.join(' ')}`);
const child = spawn(foundryBin('anvil'), args, { stdio: 'inherit' });
child.on('error', (error) => {
  console.error(`Could not start anvil (${error.message}). Install Foundry: https://getfoundry.sh`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
