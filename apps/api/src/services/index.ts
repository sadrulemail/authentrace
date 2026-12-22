import type { ChainGateway } from '../chain/index.js';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { KeyVault } from '../lib/crypto.js';
import { createMailer, type Mailer } from '../lib/mailer.js';
import { AnchorService } from './anchors.js';
import { ApiKeyService } from './api-keys.js';
import { AuditLog } from './audit.js';
import { ContainerService } from './containers.js';
import { CustodyService } from './custody.js';
import { EmailService } from './emails.js';
import { EpcisService } from './epcis-capture.js';
import { ExportService } from './exports.js';
import { InsightService } from './insights.js';
import { EventLedger } from './ledger.js';
import { LotService } from './lots.js';
import { NfcService } from './nfc.js';
import { NoticeService } from './notices.js';
import { Notifier } from './notifier.js';
import { OrganizationService } from './organizations.js';
import { OwnershipService } from './ownership.js';
import { ProductService } from './products.js';
import { RecallPublisher } from './recalls.js';
import { ReportService } from './reports.js';
import { ResolverService } from './resolver.js';
import { ShipmentService } from './shipments.js';
import { UnitService } from './units.js';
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
  emails: EmailService;
  organizations: OrganizationService;
  users: UserService;
  products: ProductService;
  lots: LotService;
  custody: CustodyService;
  containers: ContainerService;
  shipments: ShipmentService;
  epcis: EpcisService;
  exports: ExportService;
  verification: VerificationService;
  anchors: AnchorService;
  insights: InsightService;
  reports: ReportService;
  resolver: ResolverService;
  nfc: NfcService;
  ownership: OwnershipService;
  notices: NoticeService;
  units: UnitService;
}

export function createServices(deps: {
  config: Config;
  db: Database;
  chain: ChainGateway;
  log: Logger;
  /** Replaces the SMTP server in the configuration, for tests. */
  mailer?: Mailer | undefined;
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
  const emails = new EmailService(
    db,
    deps.mailer ?? (config.email.smtp ? createMailer(config.email.smtp) : null),
    { portalUrl: config.publicVerifyUrl, intervalSeconds: config.email.intervalSeconds },
    log,
  );
  const notifier = new Notifier(webhooks, emails);
  const custody = new CustodyService(db, organizations, ledger, notifier);
  const containers = new ContainerService(db, custody, { publicVerifyUrl: config.publicVerifyUrl });
  const recalls = new RecallPublisher(db, chain, log);
  const nfc = new NfcService(db, vault, audit, { publicVerifyUrl: config.publicVerifyUrl });
  const ownership = new OwnershipService(db, vault, ledger, organizations);
  const notices = new NoticeService(db);
  return {
    config,
    db,
    chain,
    vault,
    audit,
    apiKeys: new ApiKeyService(db, vault, audit),
    webhooks,
    emails,
    organizations,
    users: new UserService(db, organizations, vault, audit, emails, {
      portalUrl: config.publicVerifyUrl,
    }),
    products: new ProductService(db),
    lots: new LotService(
      db,
      organizations,
      ledger,
      vault,
      chain,
      notifier,
      recalls,
      { publicVerifyUrl: config.publicVerifyUrl, maxLotQuantity: config.maxLotQuantity },
      log,
    ),
    custody,
    containers,
    epcis: new EpcisService(db, custody, containers),
    shipments: new ShipmentService(db, custody, containers, { overdueDays: config.shipmentOverdueDays }),
    verification: new VerificationService(
      db,
      vault,
      ledger,
      chain,
      notifier,
      {
        maxDistinctDevices: config.risk.maxDistinctDevices,
        impossibleTravelKmh: config.risk.impossibleTravelKmh,
      },
      nfc,
      ownership,
      notices,
    ),
    anchors: new AnchorService(
      db,
      chain,
      recalls,
      {
        maxEvents: config.anchor.maxEvents,
        intervalSeconds: config.anchor.intervalSeconds,
        publicApiUrl: config.publicApiUrl,
      },
      log,
    ),
    insights: new InsightService(db),
    exports: new ExportService(db),
    reports: new ReportService(db, vault, notifier),
    resolver: new ResolverService(db, { resolverRoot: config.publicVerifyUrl }),
    nfc,
    ownership,
    notices,
    units: new UnitService(db, ledger, custody, ownership, nfc),
  };
}
