import { describe, expect, it } from 'vitest';
import { ANVIL_DEV_PRIVATE_KEY, loadConfig } from '../src/config.js';
import { TEST_ENV } from './helpers.js';

const production = { ...TEST_ENV, NODE_ENV: 'production', LOG_LEVEL: 'info' };

describe('configuration', () => {
  it('loads a valid environment and normalises URLs and lists', () => {
    const config = loadConfig({
      ...TEST_ENV,
      PUBLIC_VERIFY_URL: 'https://verify.example.test/',
      CORS_ORIGINS: 'https://a.test, https://b.test',
    });
    expect(config.publicVerifyUrl).toBe('https://verify.example.test');
    expect(config.corsOrigins).toEqual(['https://a.test', 'https://b.test']);
    expect(config.keyEncryptionKey).toHaveLength(32);
  });

  it('treats empty values as unset', () => {
    expect(loadConfig({ ...TEST_ENV, DATABASE_URL: '' }).database.url).toBeUndefined();
  });

  it('refuses short or malformed secrets', () => {
    expect(() => loadConfig({ ...TEST_ENV, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...TEST_ENV, KEY_ENCRYPTION_KEY: 'abc' })).toThrow(/KEY_ENCRYPTION_KEY/);
  });

  it('refuses the example secrets in production', () => {
    expect(() =>
      loadConfig({ ...production, JWT_SECRET: 'change-me-to-a-random-string-of-at-least-32-characters' }),
    ).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...production, KEY_ENCRYPTION_KEY: '0'.repeat(64) })).toThrow(
      /KEY_ENCRYPTION_KEY/,
    );
    expect(() => loadConfig(production)).not.toThrow();
  });

  it("refuses Anvil's public test key on any chain but a local one", () => {
    const evm = {
      ...TEST_ENV,
      CHAIN_MODE: 'evm',
      CHAIN_AUTO_DEPLOY: 'true',
      CHAIN_PRIVATE_KEY: ANVIL_DEV_PRIVATE_KEY,
    };
    expect(() => loadConfig(evm)).not.toThrow();
    expect(() => loadConfig({ ...evm, CHAIN_ID: '80002' })).toThrow(/Anvil's public test key/);
  });

  it('requires a signing key and a registry when anchoring on-chain', () => {
    expect(() => loadConfig({ ...TEST_ENV, CHAIN_MODE: 'evm' })).toThrow(/CHAIN_PRIVATE_KEY/);
    expect(() =>
      loadConfig({ ...TEST_ENV, CHAIN_MODE: 'evm', CHAIN_PRIVATE_KEY: `0x${'1'.repeat(64)}` }),
    ).toThrow(/REGISTRY_ADDRESS/);
  });
});
