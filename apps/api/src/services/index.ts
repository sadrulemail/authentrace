import type { ChainGateway } from '../chain/index.js';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { KeyVault } from '../lib/crypto.js';
import { AnchorService } from './anchors.js';
import { CustodyService } from './custody.js';
import { InsightService } from './insights.js';
import { EventLedger } from './ledger.js';
import { LotService } from './lots.js';
import { OrganizationService } from './organizations.js';
import { ProductService } from './products.js';
import { UserService } from './users.js';
import type { Logger } from './util.js';
import { VerificationService } from './verification.js';

export interface Services {
  config: Config;
  db: Database;
  chain: ChainGateway;
  vault: KeyVault;
  organizations: OrganizationService;
  users: UserService;
  products: ProductService;
  lots: LotService;
  custody: CustodyService;
  verification: VerificationService;
  anchors: AnchorService;
  insights: InsightService;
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
  return {
    config,
    db,
    chain,
    vault,
    organizations,
    users: new UserService(db, organizations),
    products: new ProductService(db),
    lots: new LotService(
      db,
      organizations,
      ledger,
      vault,
      chain,
      { publicVerifyUrl: config.publicVerifyUrl, maxLotQuantity: config.maxLotQuantity },
      log,
    ),
    custody: new CustodyService(db, organizations, ledger),
    verification: new VerificationService(db, vault, ledger, chain, {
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
  };
}
