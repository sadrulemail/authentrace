<div align="center">

<img src="apps/web/public/favicon.svg" alt="" width="72" height="72" />

# AuthenTrace

**Supply chain traceability and product authentication, anchored on a blockchain.**

Scan a QR code, know in two seconds whether a medicine, a garment or a food product is genuine,
and see every step it took from the factory to your hands.

[![License: MIT](https://img.shields.io/badge/license-MIT-0f766e.svg)](LICENSE)
![Node.js 22](https://img.shields.io/badge/node-%E2%89%A522.13-0f766e)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-0f766e)
![GS1 Digital Link](https://img.shields.io/badge/GS1-Digital%20Link%20%C2%B7%20EPCIS%202.0-0f766e)
![Solidity](https://img.shields.io/badge/Solidity-0.8.28-0f766e)
[![Docker Hub](https://img.shields.io/badge/Docker%20Hub-amd64%20%C2%B7%20arm64-0f766e)](https://hub.docker.com/r/sadrulemail/authentrace-api)

[Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) ·
[Architecture](docs/ARCHITECTURE.md) · [API guide](docs/API.md) · [Security](SECURITY.md)

</div>

---

## Why

Counterfeit and diverted goods are a safety problem before they are a commercial one. The WHO
estimates that [1 in 10 medical products in low- and middle-income countries is substandard or
falsified](https://www.who.int/news-room/fact-sheets/detail/substandard-and-falsified-medical-products).
Garment exporters must prove origin and composition to buyers, and the EU's Digital Product
Passport will make that data mandatory. Food brands need to show an unbroken cold chain.

Paper certificates and holograms are copied. Databases can be edited by whoever runs them.
AuthenTrace gives every unit a **cryptographically signed identity** and every handover a
**signed, tamper-evident record** whose fingerprint is **written to a public blockchain**. A consumer's
phone checks all of it, in English or Bangla, without having to trust anyone.

## Screenshots

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/verify-authentic.png" alt="Phone screen: a medicine pack verified as authentic, with the checks that passed" /><br /><sub>A genuine pack, checked by phone</sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/verify-counterfeit.png" alt="Phone screen: a code that was never issued, flagged as counterfeit" /><br /><sub>A forged code, flagged as counterfeit</sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/verify-bangla.png" alt="Phone screen: the verification page in Bangla" /><br /><sub>The same check in Bangla</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/verify-desktop.png" alt="Desktop verification page: verdict, product details and the browser's own audit of signatures, fingerprints and blockchain proofs" /><br /><sub>On a desktop, with the audit the browser runs itself</sub></td>
    <td align="center" width="50%" rowspan="2" valign="top"><img src="docs/screenshots/lot-detail.png" alt="Lot page: unit counts, the signed hash-chained history, custody by partner and an integrity audit confirming all 12 records" /><br /><sub>A lot's signed history, audited in the browser</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/dashboard.png" alt="Partner dashboard with verification counts, a 14-day scan chart and verdict breakdown" /><br /><sub>Partner dashboard</sub></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><img src="docs/screenshots/anchors.png" width="70%" alt="Blockchain anchors page listing Merkle roots written on-chain, with transactions, blocks and proof downloads" /><br /><sub>Merkle roots anchored on-chain, each with a downloadable proof</sub></td>
  </tr>
</table>

## Features

### QR code-based product verification

- **Signed GS1 Digital Link QR codes**: `https://your-domain/01/{GTIN}/10/{lot}/21/{serial}?sig=…`.
  Any phone camera opens them, and they meet GS1's **Sunrise 2027** move to 2D barcodes.
- **Public verification page** with an in-browser camera scanner, manual entry of the numbers on the
  pack, and support for GS1 element strings from DataMatrix codes.
- **Clear verdicts**: _Authentic_, _Caution_, _Suspicious_, _Recalled_ or _Counterfeit_, with the
  reasons in plain language.
- **One-time scratch-off PIN** that registers the unit to its first buyer. A second claim exposes a
  copied label.
- **Secure NFC tags** (NXP NTAG 424 DNA): every tap carries a fresh AES-CMAC one-time code, so a
  cloned tag or a copied tap link is caught. Tags open the same page on any phone; Chrome on Android
  can also read them from the home page.
- **My products**: save units on the phone (nothing leaves it) and see on every visit whether one was
  recalled or warned about.
- **Report a problem** from the verification page (suspected fake, damaged packaging, quality
  defect, adverse reaction, expired): the brand owner gets a case to work through, and the consumer
  keeps a reference number.
- **GS1 Digital Link resolver**: the same URLs answer `?linkType=` requests (patient leaflet,
  instructions, certificates, recall notices and more) and return an RFC 9264 linkset, with a
  `/.well-known/gs1resolver` description file.
- **Verified in the browser**: the page itself re-checks the manufacturer's signature, every record's
  hash and signature, and every Merkle proof, so a compromised server cannot fake a history.
- **English and Bangla**, mobile first, with labelled controls, visible focus and keyboard support.

### Track origin, manufacturing, shipping and delivery

- **Serialised lots**: register a production run and every unit receives a serial number, a signed
  code and a printable label sheet (QR code + scratch-off PIN).
- **Custody chain**: manufactured → shipped → received → stored → inspected → sold, recorded by each
  partner with time, place, temperature and references. Custody only passes on receipt.
- **Shipments**: one page for what is on its way in and out. Receive all of it or the part that
  arrived, take back what was never delivered, and see what is overdue.
- **Customer returns**: a retailer takes a sold unit back into stock, as a signed record.
- **Cases and pallets (SSCC)**: pack units into a case or pallet that gets an SSCC from your GS1
  Company Prefix, print a 4×6 in logistic label with a GS1 Digital Link QR code, then ship, receive
  or unpack it in one step. Every lot inside gets its own signed event, and EPCIS exports show
  packing as AggregationEvents.
- **Journey timeline** for consumers and a technical timeline with hashes and proofs for partners,
  from the factory to the buyer and on to its later owners, repairs and recycling.
- **Digital Product Passport** templates per category: active ingredients and storage for medicines;
  fibre composition, recycled content and care for garments; ingredients, allergens and cold chain
  for food. Plus the structured passport every product shares (EU ESPR topics): **materials** with
  recycled and renewable content, **substances of concern** with checked CAS numbers, **packaging**,
  **repairability** (score, warranty, spare parts, guides) and **end of life** (recyclable share,
  instructions, take-back), also public as JSON.
- **GS1 EPCIS 2.0** (JSON-LD) both ways: partners' ERP and warehouse systems send their events to
  `/v1/epcis/capture`, read them back with `/v1/epcis/events`, and any lot exports as one document for
  buyers, auditors and regulators.
- **FSMA 204 sortable spreadsheet**: transformation, shipping and receiving events with their key
  data elements, as the CSV the US FDA can request within 24 hours under the Food Traceability Rule.

### Ownership, repairs and end of life

- **Owner registry**: the buyer registers a sold unit with its PIN and keeps an owner key on the
  phone. No name or email is stored.
- **Ownership transfer** for resale or gifts with a one-time code (valid 7 days, cancelled after 5
  wrong attempts). Each transfer is a signed record, and the next owner's scans start a fresh
  history.
- **Stolen units**: the owner reports a unit stolen, and anyone who scans it is told not to buy it.
- **Repair & recycling partners** look units up by code and record repairs (what was done) and
  recycling. A recycled code verifies as counterfeit, so it cannot be reused on a fake.

### Prevent counterfeit products

- **Forged and unknown codes** fail on the signature or the registry.
- **Clone detection**: one code scanned on too many devices, or in two places no vehicle could link in
  time (impossible travel), or PIN conflicts.
- **Market diversion**: units scanned outside the market they were released for.
- **Cold-chain excursions**: recorded temperatures outside the product's storage range.
- **Expiry, decommissioned codes and units not yet released for sale.**
- **Recalls** in one click: every unit verifies as _Recalled_ at once, with the risk level, what to
  do and the official notice, and the recall is published on-chain. The lot page shows how far it
  has reached: units scanned since, owners told, units taken back.
- **Counterfeit warnings and safety notices** from manufacturers and regulators, shown on every scan
  of the product, and a **public recalls and alerts page** anyone can search.
- **Alerts** for manufacturers, current holders and regulators, with location, device and reason.
- **Scan analytics**: where and when people check your products, and why scans were flagged.

### Blockchain anchoring, done properly

- Commercial data stays off-chain. Batches of event hashes become a **Merkle tree**, and only the
  32-byte root is written to the `AuthenticityRegistry` contract (any EVM chain: Polygon, Base,
  Ethereum, a private network, or the bundled local Anvil node).
- Each record carries its **Merkle proof**; anyone can check it against the chain with the contract's
  `verifyEvent()` or the published proof documents.
- **Append-only ledger** in PostgreSQL, enforced by triggers, plus a one-click **integrity audit** that
  recomputes every hash, link, signature and proof.

### Secure portal and integrations

- **Two-factor authentication** with authenticator apps (TOTP) and one-time recovery codes, account
  lockout after repeated failed sign-ins, sign-out that ends the session on the server, "sign out
  everywhere", and temporary passwords that must be replaced at first sign-in.
- **Team management**: administrators add users as admin, operator or viewer, reset passwords and
  deactivate accounts. Security-relevant actions go to an append-only security log.
- **Organisation API keys** for ERP, WMS and label printer integrations, limited to scopes (read,
  print labels, record events, recall and more), shown once and stored only as keyed hashes.
- **Email**: each person chooses which recalls, shipments, reports and flagged scans to hear about; a
  forgotten password is reset with a link that works once. Any SMTP server will do.
- **Webhooks** for flagged scans, consumer reports, recalls and shipments, signed as the
  [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
  specification describes, sent from a transactional outbox with retries over about three days,
  and guarded against server-side request forgery.

### Built for these sectors

| Sector              | What matters                                                      | How AuthenTrace covers it                                                                            |
| ------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Pharmaceuticals** | Falsified medicines, recalls, DSCSA / EU FMD / DGDA serialisation | Serialised GTIN + lot + serial, verification at the pharmacy counter, expiry checks, instant recalls |
| **Garments**        | Proof of origin and composition for EU buyers, DPP                | Textile passport (fibre, recycled content, care, repair), export journey, market-diversion alerts    |
| **Food**            | Cold chain, freshness, FSMA 204 traceability                      | Temperatures on every handover, excursion warnings to consumers, FSMA 204 sortable spreadsheet       |
| **Exporters**       | Buyers ask for verifiable provenance and standard data            | EPCIS 2.0 capture and export, portal for importers, signed records any buyer can verify              |

## How it works

```mermaid
flowchart LR
  A["Manufacturer registers a lot<br/>units get signed codes"] --> B["Labels printed<br/>QR + scratch-off PIN"]
  B --> C["Partners record shipped,<br/>received, stored, sold"]
  C --> D[("Signed, hash-chained<br/>event ledger")]
  D --> E["Merkle root anchored<br/>on the blockchain"]
  F["Consumer scans the QR"] --> G["Verify page: signature,<br/>history and proofs checked<br/>in the browser"]
  D -.-> G
  E -.-> G
  G --> H{"Verdict"}
```

1. **Identity.** Each unit's code is signed with the manufacturer's Ed25519 key. A code that was
   never issued cannot carry a valid signature.
2. **History.** Each supply chain event is SHA-256 hashed over canonical JSON (RFC 8785), signed by
   the partner that recorded it and chained to the lot's previous event.
3. **Timestamp.** Event hashes are anchored on-chain as Merkle roots (OpenZeppelin-compatible).
4. **Risk.** Every scan runs through rules for clones, impossible travel, diversion, cold chain,
   expiry and recalls.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

### Option 1: Docker, with the published images

The quickest start, with nothing to build. Requires Docker with Compose and Node.js 22.13+ (only
to generate secrets).

```bash
git clone https://github.com/sadrulemail/authentrace.git
cd authentrace
node scripts/init-env.mjs          # creates .env with random secrets
docker compose -f docker-compose.yml -f docker-compose.hub.yml up -d
```

Open **http://localhost:8080** and sign in with one of the [demo accounts](#demo-accounts) (the
published web app doesn't list them on its sign-in page). The images,
[`sadrulemail/authentrace-api`](https://hub.docker.com/r/sadrulemail/authentrace-api) and
[`sadrulemail/authentrace-web`](https://hub.docker.com/r/sadrulemail/authentrace-web), run on amd64
and arm64. `latest` is the newest build of `main`; releases are tagged by version (`1.2.0`, `1.2`)
and every build by commit (`sha-<commit>`). To pin one, add `AUTHENTRACE_TAG=1.2.0` to `.env`. To
update, run the same command with `pull` instead of `up -d`, then `up -d` again. Port settings and
`down` work as in Option 2, with the same two `-f` options.

### Option 2: Docker, built from source

Requires Docker with Compose and Node.js 22.13+ (only to generate secrets).

```bash
git clone --recurse-submodules https://github.com/sadrulemail/authentrace.git
cd authentrace
node scripts/init-env.mjs          # creates .env with random secrets
docker compose up --build
```

Open **http://localhost:8080**. The stack runs PostgreSQL, a local Anvil blockchain with the
registry contract deployed automatically, the API, and nginx serving the web app. Demo data is
loaded on first start.

Port 8080 or 8545 already taken? Pick others, and tell the API the address people will open:

```bash
WEB_HOST_PORT=8081 ANVIL_HOST_PORT=8546 STACK_PUBLIC_URL=http://localhost:8081 docker compose up --build
```

Stop the stack with `docker compose down` (add `-v` to delete its database and chain too).

### Option 3: Local development

Requires Node.js 22.13+ and pnpm 10 (`npm install -g pnpm`).

```bash
pnpm install
pnpm env:init                      # .env with random secrets
pnpm dev                           # API on :4000, web app on :5173
```

Open **http://localhost:5173**. The API uses embedded PGlite (PostgreSQL compiled to WebAssembly),
so there is no database to install. API reference: http://localhost:4000/docs.

To anchor on a local chain, install [Foundry](https://getfoundry.sh), then:

```bash
pnpm chain                         # Anvil on :8545, in a second terminal
# in .env: CHAIN_MODE=evm (CHAIN_AUTO_DEPLOY=true deploys the contract on first start)
pnpm dev
```

If port 8545 is in use, start the chain with `ANVIL_PORT=8546 pnpm chain` and set
`CHAIN_RPC_URL=http://127.0.0.1:8546` in `.env`.

### Demo accounts

All demo accounts use the password **`Demo#2026`** (set `SEED_PASSWORD` to change it).

| Email                          | Organisation                              | Role         |
| ------------------------------ | ----------------------------------------- | ------------ |
| `admin@authentrace.test`       | AuthenTrace Operations                    | Platform     |
| `qa@riverstone.test`           | Riverstone Pharmaceuticals Ltd.           | Manufacturer |
| `ops@greenloom.test`           | Greenloom Apparel Ltd.                    | Manufacturer |
| `ops@harvestvalley.test`       | Harvest Valley Dairy Ltd.                 | Manufacturer |
| `warehouse@deltapharma.test`   | Delta Pharma Distribution                 | Distributor  |
| `dispatch@swiftmove.test`      | SwiftMove Logistics                       | Logistics    |
| `store@citycare.test`          | CityCare Pharmacy                         | Retailer     |
| `store@freshmart.test`         | FreshMart Superstore                      | Retailer     |
| `buyer@nordic-outfitters.test` | Nordic Outfitters GmbH                    | Retailer     |
| `inspector@ndra.test`          | National Drug Regulatory Authority (demo) | Regulator    |
| `workshop@reloop.test`         | ReLoop Repair & Recycling                 | Repair       |

The demo data tells five stories:

- **Napacet 500 mg** (lot `NPC-2611A`): a clean pharmacy chain, then a genuine code copied onto fake
  packs: scanned on six devices, in Kolkata and Dhaka ten minutes apart, and its PIN claimed twice.
- **Amoxiriv 250 mg** (lot `AMX-2610R`): recalled after it reached the pharmacy.
- **Organic cotton T-shirt** (lot `GLT-26-IND`): exported from Ashulia via Chattogram to Hamburg and
  Berlin, with a full textile passport.
- **Mishti doi** (lot `HVD-DOI-1204`): received at 12.5 °C against a 2–8 °C storage range.
- **After the sale** (T-shirts `GL000001`–`GL000008`): one resold to a second owner, one repaired by
  ReLoop, one recycled, and four with secure NFC tags, one of them tapped and then replayed from a
  copied link. Riverstone has published a counterfeit warning about fake Napacet packs.

Sign in as `qa@riverstone.test`, open **Lots → NPC-2611A → Labels**, and scan a label with your
phone, or type the numbers printed on it into the home page. To scan from a phone on your network,
set `PUBLIC_VERIFY_URL=http://<your-computer's-IP>:5173` and start the web app with
`pnpm --filter @authentrace/web dev --host`.

## Configuration

Every setting is an environment variable, validated at start-up. The full list with explanations is
in [`.env.example`](.env.example). The ones you will touch first:

| Variable                     | Default                 | Purpose                                                                  |
| ---------------------------- | ----------------------- | ------------------------------------------------------------------------ |
| `DATABASE_URL`               | _(empty: PGlite)_       | PostgreSQL connection string                                             |
| `JWT_SECRET`                 | _(required)_            | Signs session tokens                                                     |
| `KEY_ENCRYPTION_KEY`         | _(required)_            | 32-byte hex master key: encrypts signing keys, derives PINs. Back it up. |
| `PUBLIC_VERIFY_URL`          | `http://localhost:5173` | Base URL printed into every QR code                                      |
| `CHAIN_MODE`                 | `disabled`              | `evm` to anchor roots and recalls on-chain                               |
| `CHAIN_RPC_URL`, `CHAIN_ID`  | Anvil                   | The EVM network                                                          |
| `CHAIN_PRIVATE_KEY`          |                         | Service wallet for anchoring (needs gas)                                 |
| `REGISTRY_ADDRESS`           |                         | Deployed `AuthenticityRegistry`, or `CHAIN_AUTO_DEPLOY=true`             |
| `ANCHOR_INTERVAL_SECONDS`    | `60`                    | How often pending events are anchored                                    |
| `RISK_MAX_DEVICES`           | `5`                     | Devices per unit before a clone is suspected                             |
| `RISK_IMPOSSIBLE_TRAVEL_KMH` | `900`                   | Speed above which two scans cannot be the same unit                      |
| `RATE_LIMIT_VERIFY`          | `30`                    | Verifications per minute per IP                                          |
| `RATE_LIMIT_REPORT`          | `5`                     | Consumer problem reports per minute per IP                               |
| `WEBHOOK_TIMEOUT_SECONDS`    | `15`                    | How long a webhook endpoint has to answer                                |
| `SMTP_URL`, `EMAIL_FROM`     |                         | Mail server and sender: turn on email and password reset by link         |
| `SHIPMENT_OVERDUE_DAYS`      | `7`                     | Days after which a shipment counts as overdue                            |
| `TRUST_PROXY`                | `false`                 | How many reverse proxies stand in front of the API                       |
| `SEED_DEMO_DATA`             | `false`                 | Load the demo data into an empty database                                |

### Deploying the registry to a public chain

```bash
# .env: CHAIN_RPC_URL=https://rpc-amoy.polygon.technology  CHAIN_ID=80002  CHAIN_PRIVATE_KEY=0x…
REGISTRY_ADMIN=0xYourMultisig pnpm deploy:registry
# then set CHAIN_MODE=evm and REGISTRY_ADDRESS=<printed address>
```

The service wallet receives only the anchoring and recall roles; the admin role goes to
`REGISTRY_ADMIN`. See [SECURITY.md](SECURITY.md) for key handling.

## Tech stack

| Layer          | Technology                                                                               |
| -------------- | ---------------------------------------------------------------------------------------- |
| Web app        | React 19, React Router 7, TanStack Query 5, Tailwind CSS 4, Vite 8, qr-scanner           |
| API            | Node.js 22, Fastify 5, Zod 4 (validation and OpenAPI), viem 2                            |
| Data           | PostgreSQL 17 (append-only triggers), PGlite for development and tests                   |
| Cryptography   | Ed25519 and SHA-256 / keccak-256 via audited `@noble` libraries, RFC 8785 canonical JSON |
| Smart contract | Solidity 0.8.28, OpenZeppelin Contracts 5 (`AccessControl`, `MerkleProof`), Foundry      |
| Standards      | GS1 Digital Link, GS1 EPCIS 2.0 / CBV 2.0, EU ESPR Digital Product Passport              |
| Delivery       | Docker multi-stage images (amd64 and arm64, on Docker Hub), nginx with a strict CSP      |

## Project structure

```
authentrace/
├── apps/
│   ├── api/                 Fastify REST API
│   │   ├── src/routes/      HTTP endpoints (OpenAPI at /docs)
│   │   ├── src/services/    Lots, custody, ledger, verification, anchoring, insights
│   │   ├── src/db/          Schema, migrations, PostgreSQL / PGlite client
│   │   ├── src/chain/       EVM gateway and the typed contract artifact
│   │   ├── src/seed/        Demo data
│   │   └── test/            Integration tests (in-memory database, fake chain)
│   └── web/                 React app
│       └── src/pages/       public/ (home, verify) and portal/ (dashboard, lots, …)
├── packages/core/           Shared crypto, GS1, Merkle, EPCIS and risk rules
├── contracts/               AuthenticityRegistry.sol and Foundry tests
├── docker/                  nginx configuration
├── docs/                    Architecture and API guides
└── scripts/                 Dev chain, contract build, env setup
```

## Testing and quality

```bash
pnpm check            # format, lint, type-check, all tests, contract tests
pnpm test             # unit and integration tests
pnpm test:contracts   # Foundry unit and fuzz tests (requires Foundry)
```

- **Core**: hashing and canonical JSON, signatures, Merkle proofs, GS1 parsing and check digits,
  EPCIS mapping, and every risk rule.
- **API**: end-to-end flows against a real PostgreSQL engine (PGlite in memory): lot registration,
  custody rules, verification verdicts, PINs, anchoring with proofs, on-chain recalls, EPCIS export,
  tamper detection with the database triggers disabled, visibility between partners, rate limits
  and configuration guards; two-factor sign-in, lockout and team management; consumer reports;
  the GS1 resolver; API key scopes and webhook signing, retries and SSRF guards; packing, shipping
  and unpacking cases; the FSMA 204 spreadsheet; shipments, returns, email and password reset; scan
  analytics; EPCIS capture and queries; the owner registry and transfers; NFC tap codes (RFC 4493
  and NXP AN12196 test vectors, replays, forged and moved tags); repairs and recycling; notices,
  public alerts and the passport; and a regression test for every bug fixed.
- **Web**: the in-browser audit (including tampered records, forged signatures and wrong proofs),
  code parsing (with NFC tap links), serial ranges, the passport editor and the "My products" store.
- **Contract**: roles and operator rotation, anchoring, recalls, proof verification against a vector
  produced by the TypeScript code, and fuzz tests.

Run `pnpm check` before pushing; `docker compose build` checks the images.

## Roadmap

- Hardware-backed or partner-held signing keys (HSM / KMS, WebAuthn)
- Single sign-on (OIDC, SAML) and passkeys for the portal
- Nested aggregation (cases on pallets) and GS1-128 barcodes on logistic labels
- Full FSMA 204 location descriptions (street address and phone number per location)
- Offline-first scanning for field inspectors

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) to get set up, and the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Sadrul Alom
