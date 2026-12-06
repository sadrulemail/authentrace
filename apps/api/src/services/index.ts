import type { ChainGateway } from '../chain/index.js';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { KeyVault } from '../lib/crypto.js';
import { AnchorService } from './anchors.js';
import { ApiKeyService } from './api-keys.js';
import { AuditLog } from './audit.js';
import { ContainerService } from './containers.js';
import { CustodyService } from './custody.js';
import { ExportService } from './exports.js';
import { InsightService } from './insights.js';
import { EventLedger } from './ledger.js';
import { LotService } from './lots.js';
import { OrganizationService } from './organizations.js';
import { ProductService } from './products.js';
import { ReportService } from './reports.js';
import { ResolverService } from './resolver.js';
import { UserService } from './users.js';
import type { Logger } from './util.js';
import { VerificationService } from './verification.js';
import { WebhookService } from './webhooks.js';

export interface Services {
  config: Config;
  db: Database;
  chain: ChainGateway;
  vault: KeyVault;
  audit: AuditLog;
  apiKeys: ApiKeyService;
  webhooks: WebhookService;
  organizations: OrganizationService;
  users: UserService;
  products: ProductService;
  lots: LotService;
  custody: CustodyService;
  containers: ContainerService;
  exports: ExportService;
  verification: VerificationService;
  anchors: AnchorService;
  insights: InsightService;
  reports: ReportService;
  resolver: ResolverService;
}

export function createServices(deps: {
  config: Config;
  db: Database;
  chain: ChainGateway;
  log: Logger;
}): Services {
  const { config, db, chain, log } = deps;
  const vault = new KeyVault(config.keyEncryptionKey);
  const ledger = new EventLedger(chain.info);
  const organizations = new OrganizationService(db, vault);
  const audit = new AuditLog(db);
  const webhooks = new WebhookService(
    db,
    vault,
    audit,
    {
      intervalSeconds: config.webhooks.intervalSeconds,
      timeoutSeconds: config.webhooks.timeoutSeconds,
      allowPrivateNetworks: config.webhooks.allowPrivateNetworks,
      portalUrl: config.publicVerifyUrl,
    },
    log,
  );
  const custody = new CustodyService(db, organizations, ledger);
  return {
    config,
    db,
    chain,
    vault,
    audit,
    apiKeys: new ApiKeyService(db, vault, audit),
    webhooks,
    organizations,
    users: new UserService(db, organizations, vault, audit),
    products: new ProductService(db),
    lots: new LotService(
      db,
      organizations,
      ledger,
      vault,
      chain,
      webhooks,
      { publicVerifyUrl: config.publicVerifyUrl, maxLotQuantity: config.maxLotQuantity },
      log,
    ),
    custody,
    containers: new ContainerService(db, custody, { publicVerifyUrl: config.publicVerifyUrl }),
    verification: new VerificationService(db, vault, ledger, chain, webhooks, {
      maxDistinctDevices: config.risk.maxDistinctDevices,
      impossibleTravelKmh: config.risk.impossibleTravelKmh,
    }),
    anchors: new AnchorService(
      db,
      chain,
      {
        maxEvents: config.anchor.maxEvents,
        intervalSeconds: config.anchor.intervalSeconds,
        publicApiUrl: config.publicApiUrl,
      },
      log,
    ),
    insights: new InsightService(db),
    exports: new ExportService(db),
    reports: new ReportService(db, vault, webhooks),
    resolver: new ResolverService(db, { resolverRoot: config.publicVerifyUrl }),
  };
}
