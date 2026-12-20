import { isIP } from 'node:net';
import { z } from 'zod';

/** Anvil's first test account: published in Foundry's docs, so anyone can spend from it. Local chains only. */
export const ANVIL_DEV_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const flag = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');

function isAddressOrRange(value: string): boolean {
  const [address = '', bits, ...rest] = value.split('/');
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (version === 4 ? 32 : 128));
}

/**
 * Which hops of X-Forwarded-For to believe. A proxy appends the address it saw to whatever the
 * client sent, so only the last entries are trustworthy: believing all of them would let a client
 * pick its own address and walk around every rate limit. `true` therefore means one proxy.
 */
const trustProxy = z.string().transform((value, ctx): false | number | string[] => {
  if (value === 'false' || value === '0') return false;
  if (value === 'true') return 1;
  if (/^[1-9]\d?$/.test(value)) return Number(value);
  const proxies = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (proxies.length > 0 && proxies.every(isAddressOrRange)) return proxies;
  ctx.addIssue({
    code: 'custom',
    message: 'must be true, false, a number of proxies, or a list of IP addresses and CIDR ranges',
  });
  return z.NEVER;
});

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_URL: z.string().optional(),
    PGLITE_DATA_DIR: z.string().default('./data/pglite'),

    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_TTL: z.string().default('8h'),
    KEY_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'must be 32 bytes, hex encoded (64 characters)'),

    PUBLIC_VERIFY_URL: z.url().default('http://localhost:5173'),
    PUBLIC_API_URL: z.url().default('http://localhost:4000'),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    TRUST_PROXY: trustProxy.default(false),
    GEO_COUNTRY_HEADER: z.string().optional(),

    CHAIN_MODE: z.enum(['disabled', 'evm']).default('disabled'),
    CHAIN_RPC_URL: z.url().default('http://127.0.0.1:8545'),
    CHAIN_ID: z.coerce.number().int().positive().default(31337),
    CHAIN_NAME: z.string().default('Anvil (local)'),
    CHAIN_PRIVATE_KEY: z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 0x-prefixed 32-byte hex key')
      .optional(),
    REGISTRY_ADDRESS: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed address')
      .optional(),
    CHAIN_AUTO_DEPLOY: flag.default(false),
    CHAIN_EXPLORER_URL: z.url().optional(),

    ANCHOR_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
    ANCHOR_MAX_EVENTS: z.coerce.number().int().min(1).max(10_000).default(1000),

    RISK_MAX_DEVICES: z.coerce.number().int().min(1).default(5),
    RISK_IMPOSSIBLE_TRAVEL_KMH: z.coerce.number().positive().default(900),
    MAX_LOT_QUANTITY: z.coerce.number().int().min(1).max(100_000).default(5000),
    RATE_LIMIT_VERIFY: z.coerce.number().int().min(1).default(30),
    RATE_LIMIT_LOGIN: z.coerce.number().int().min(1).default(10),
    RATE_LIMIT_REPORT: z.coerce.number().int().min(1).default(5),

    WEBHOOK_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(5),
    WEBHOOK_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(30).default(15),
    WEBHOOK_ALLOW_PRIVATE_NETWORKS: flag.default(false),

    SMTP_URL: z
      .url({ protocol: /^smtps?$/, error: 'must look like smtps://user:password@smtp.example.com' })
      .optional(),
    EMAIL_FROM: z.string().optional(),
    EMAIL_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(10),
    SHIPMENT_OVERDUE_DAYS: z.coerce.number().int().min(1).max(365).default(7),

    SEED_DEMO_DATA: flag.default(false),
  })
  .superRefine((env, ctx) => {
    if (env.CHAIN_MODE === 'evm' && !env.CHAIN_PRIVATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['CHAIN_PRIVATE_KEY'],
        message: 'is required when CHAIN_MODE=evm',
      });
    }
    if (env.CHAIN_MODE === 'evm' && !env.REGISTRY_ADDRESS && !env.CHAIN_AUTO_DEPLOY) {
      ctx.addIssue({
        code: 'custom',
        path: ['REGISTRY_ADDRESS'],
        message: 'is required when CHAIN_MODE=evm, unless CHAIN_AUTO_DEPLOY=true',
      });
    }
    if (env.SMTP_URL && !env.EMAIL_FROM) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_FROM'],
        message: 'is required when SMTP_URL is set, e.g. AuthenTrace <no-reply@example.com>',
      });
    }
    if (env.NODE_ENV === 'production' && /change[-_]?me/i.test(env.JWT_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'still holds the example value' });
    }
    if (env.NODE_ENV === 'production' && /^0+$/.test(env.KEY_ENCRYPTION_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['KEY_ENCRYPTION_KEY'],
        message: 'still holds the example value',
      });
    }
    if (env.CHAIN_PRIVATE_KEY?.toLowerCase() === ANVIL_DEV_PRIVATE_KEY && env.CHAIN_ID !== 31337) {
      ctx.addIssue({
        code: 'custom',
        path: ['CHAIN_PRIVATE_KEY'],
        message:
          "is Anvil's public test key, which must never be used outside a local chain (CHAIN_ID 31337)",
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export interface Config {
  env: Env['NODE_ENV'];
  host: string;
  port: number;
  logLevel: Env['LOG_LEVEL'];
  database: { url: string | undefined; pgliteDataDir: string };
  auth: { jwtSecret: string; jwtTtl: string };
  keyEncryptionKey: Buffer;
  publicVerifyUrl: string;
  publicApiUrl: string;
  corsOrigins: string[];
  /** False, the number of proxies in front, or their addresses. */
  trustProxy: false | number | string[];
  geoCountryHeader: string | undefined;
  chain: {
    mode: Env['CHAIN_MODE'];
    rpcUrl: string;
    chainId: number;
    chainName: string;
    privateKey: `0x${string}` | undefined;
    registryAddress: `0x${string}` | undefined;
    autoDeploy: boolean;
    explorerUrl: string | undefined;
  };
  anchor: { intervalSeconds: number; maxEvents: number };
  risk: { maxDistinctDevices: number; impossibleTravelKmh: number };
  maxLotQuantity: number;
  /** Requests per minute per client IP. */
  rateLimit: { verify: number; login: number; report: number };
  webhooks: { intervalSeconds: number; timeoutSeconds: number; allowPrivateNetworks: boolean };
  /** Without an SMTP server the platform sends no email. */
  email: { smtp: { smtpUrl: string; from: string } | null; intervalSeconds: number };
  shipmentOverdueDays: number;
  seedDemoData: boolean;
}

/** Validates the environment once at start-up; the process refuses to start on bad configuration. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  // Treat `KEY=` lines in .env files as "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const env = parsed.data;
  return {
    env: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    database: { url: env.DATABASE_URL, pgliteDataDir: env.PGLITE_DATA_DIR },
    auth: { jwtSecret: env.JWT_SECRET, jwtTtl: env.JWT_TTL },
    keyEncryptionKey: Buffer.from(env.KEY_ENCRYPTION_KEY, 'hex'),
    publicVerifyUrl: env.PUBLIC_VERIFY_URL.replace(/\/+$/, ''),
    publicApiUrl: env.PUBLIC_API_URL.replace(/\/+$/, ''),
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    trustProxy: env.TRUST_PROXY,
    geoCountryHeader: env.GEO_COUNTRY_HEADER?.toLowerCase(),
    chain: {
      mode: env.CHAIN_MODE,
      rpcUrl: env.CHAIN_RPC_URL,
      chainId: env.CHAIN_ID,
      chainName: env.CHAIN_NAME,
      privateKey: env.CHAIN_PRIVATE_KEY as `0x${string}` | undefined,
      registryAddress: env.REGISTRY_ADDRESS as `0x${string}` | undefined,
      autoDeploy: env.CHAIN_AUTO_DEPLOY,
      explorerUrl: env.CHAIN_EXPLORER_URL?.replace(/\/+$/, ''),
    },
    anchor: { intervalSeconds: env.ANCHOR_INTERVAL_SECONDS, maxEvents: env.ANCHOR_MAX_EVENTS },
    risk: { maxDistinctDevices: env.RISK_MAX_DEVICES, impossibleTravelKmh: env.RISK_IMPOSSIBLE_TRAVEL_KMH },
    maxLotQuantity: env.MAX_LOT_QUANTITY,
    rateLimit: { verify: env.RATE_LIMIT_VERIFY, login: env.RATE_LIMIT_LOGIN, report: env.RATE_LIMIT_REPORT },
    webhooks: {
      intervalSeconds: env.WEBHOOK_INTERVAL_SECONDS,
      timeoutSeconds: env.WEBHOOK_TIMEOUT_SECONDS,
      allowPrivateNetworks: env.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
    },
    email: {
      smtp: env.SMTP_URL && env.EMAIL_FROM ? { smtpUrl: env.SMTP_URL, from: env.EMAIL_FROM } : null,
      intervalSeconds: env.EMAIL_INTERVAL_SECONDS,
    },
    shipmentOverdueDays: env.SHIPMENT_OVERDUE_DAYS,
    seedDemoData: env.SEED_DEMO_DATA,
  };
}
