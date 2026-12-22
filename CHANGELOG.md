# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.0] - 2026-12-22

### Added

- **Owner registry and ownership transfer**: the buyer of a sold unit registers it on the scan page
  (with the scratch-off PIN, or from the phone that claimed it) and gets an owner key kept on the
  phone. The owner can pass the unit on with a one-time transfer code (valid 7 days, cancelled after
  5 wrong attempts), report it stolen or found, and move the key to a new phone. Every registration
  and transfer is a signed `owner_registered` / `ownership_transferred` record in the unit's
  journey, without personal data. Scans show _You are the registered owner_ or warn that the unit
  was reported stolen, and the scan history starts again for each new owner
  (`/v1/ownership/register`, `/status`, `/transfer`, `/transfer/cancel`, `/accept`, `/stolen`).
- **Secure NFC tags (NXP NTAG 424 DNA)**: pair tags with units by UID, download the tag encoding
  file (SDM URL template, mirror offsets and per-tag AES keys; every download is in the security log)
  and every tap is checked: the tag's AES-CMAC one-time code proves it is the original, a copied tap
  link is caught by its read counter, and a forged tag fails (`/v1/lots/:id/nfc-tags`,
  `/v1/lots/:id/nfc-tags/encoding`). On Chrome for Android the home page reads tags with Web NFC.
- **Repairs and end of life**: a new _repair & recycling_ organisation type looks units up by code
  and records `repaired` (with what was done) or `recycled` on sold units. A recycled code then
  verifies as _Counterfeit_ (`CODE_RECYCLED`) so it cannot be reused on a fake. EPCIS maps them to
  the CBV `repairing` and `destroying` steps (`/v1/units/:gtin/:lot/:serial`, `…/events`).
- **Structured Digital Product Passport** (EU ESPR topics): materials with recycled and renewable
  shares, origin and certification; substances of concern with checked CAS numbers; packaging;
  repairability score, warranty, spare parts and repair links; recyclable share, instructions and
  take-back. Edited on the Products page, shown on every scan with the unit's repair count, and
  public at `/v1/public/products/:gtin/passport`.
- **Counterfeit warnings and safety notices** that a manufacturer (for its own products) or a
  regulator publishes and withdraws: shown on every scan of the product and on the public alerts
  page (`/v1/products/:id/notices`, `/v1/notices/:id/withdraw`).
- **Public recalls and alerts page** (`/alerts`, `GET /v1/public/alerts`) with search and filters.
- **Recall details**: risk level, what people should do and a link to the official notice, shown on
  every scan, in notifications and on the alerts page; the lot page shows how far the recall has
  reached (sold units scanned since, registered owners reached, units taken back).
- **My products** on the home page: units saved on the phone (never sent to the server), checked
  for recalls and warnings on every visit (`POST /v1/public/watch`, which records no scans).
- Portal **Unit lookup** page, a dashboard for repair partners, and a ReLoop Repair & Recycling demo
  account (`workshop@reloop.test`) with demo owners, a repair, a recycled unit, NFC taps and a
  counterfeit warning.

## [1.2.0] - 2026-12-20

### Added

- **GS1 EPCIS 2.0 capture**: partners' own systems record shipments, receipts, storage,
  inspections, sales, returns and cancelled shipments with `POST /v1/epcis/capture` (JSON-LD). A
  document is recorded as a whole or not at all, and an `eventID` sent again is skipped. Units are
  named by GS1 Digital Link or EPC URN, cases by SSCC.
- **GS1 EPCIS 2.0 queries**: `GET /v1/epcis/events`, with filters by time, business step and EPC,
  and paging.
- **Shipments page** and `/v1/shipments`: what is on its way in and out, receive all or some of it
  in one step, and a warning for what takes longer than `SHIPMENT_OVERDUE_DAYS`.
- **Cancel a shipment** that never left or came back undelivered, for loose units and for cases.
- **Customer returns**: a retailer takes a sold unit back into stock. The unit's scan history
  starts again, so the next buyer is not warned about the first one's scans.
- **Email notifications** for recalls, shipments, consumer reports and (opt-in) flagged scans, which
  each person chooses under _Your account_. Needs a mail server (`SMTP_URL`, `EMAIL_FROM`).
- **"Forgot your password?"** by email: a link that works once, for 30 minutes.
- **Scan analytics**: scans over time, countries, products and the reasons for flagged scans, for
  30 days, 90 days or 12 months (`GET /v1/analytics/scans`).
- Webhook events `shipment.sent`, `shipment.received` and `shipment.cancelled`.
- Search and paging for lots and products, in the portal and the API (`X-Total-Count`).

### Changed

- Serial numbers are unique per product, as a GS1 SGTIN must be: a new lot with the same prefix
  continues the numbering. Units made before keep theirs.
- Label sheets, which show the scratch-off PINs, are no longer open to viewers and `read` API keys:
  they need an operator, an administrator or a key with `labels:read`.
- `TRUST_PROXY` takes the number of proxies in front of the API, or their addresses. `true` still
  works and means one. Behind a CDN or load balancer, set `TRUST_PROXY_HOPS` for docker compose.
- `POST /v1/anchors/run` is rate limited, since every run can cost a transaction.
- Migrations `008` and `009` apply automatically at start-up.

### Fixed

- **Rate limits could be avoided**, and wrong addresses written to the security log, by sending a
  made-up `X-Forwarded-For` header.
- **Forged copies counted against the genuine unit**: scans of a copied serial with a bad signature
  could turn the real pack _Suspicious_. They now raise only their own alert.
- The verification page checked the signed records but not that the values shown next to them were
  the signed ones, and skipped a record said to be anchored that came without its proof.
- A recall made while the blockchain could not be reached was never published on-chain. It is now
  sent with the next anchoring run.
- Recalls and anchoring at the same moment could use the same transaction number, and one failed.
- A dropped PostgreSQL connection could stop the API process.
- The database guards let some columns of a recorded event change, and tables be emptied with
  `TRUNCATE`; the integrity audit now also catches a relabelled event.
- The integrity audit reported lots as tampered after the platform moved to another registry.
- Expired units could be sold; lots could be made in the future and have events from before they
  were made.
- Scan and device counts stopped growing for units that had been scanned very often.
- Text the database cannot store (such as a NUL character) caused a server error instead of a `400`,
  and names made only of spaces were accepted.
- In the portal: failed downloads said nothing, and sessions longer than 25 days ended at once. On
  the verification page, an incomplete PIN was ignored without a message.

## [1.1.0] - 2026-12-07

### Added

- **Two-factor sign-in** (TOTP authenticator apps) with one-time recovery codes; account lockout
  after repeated failed sign-ins; sign-out that ends the session on the server at once (`POST
/v1/auth/logout`); "sign out everywhere"; password changes that end other sessions.
- **Team management** for administrators: add users with temporary passwords (replaced at first
  sign-in), change roles, deactivate, reset passwords; an append-only security log.
- **Consumer reports**: "Report a problem" on the verification page (English and Bangla) with a
  reference number; a case list for brand owners with statuses and notes.
- **GS1 Digital Link resolver**: per-product links (leaflets, instructions, certificates and more),
  `linkType` redirects with language choice, RFC 9264 linksets and `/.well-known/gs1resolver`.
- **Organisation API keys** with scopes, for ERP, WMS and label printer integrations.
- **Webhooks** for flagged scans, consumer reports and recalls: Standard Webhooks signatures,
  transactional outbox, retries over about three days, secret rotation, delivery log, SSRF guard.
- **Cases and pallets**: pack units under an SSCC, print 4×6 in logistic labels with a GS1 Digital
  Link QR code, ship, receive and unpack them as one; EPCIS `AggregationEvent`s for packing.
- **FSMA 204 sortable spreadsheet** (CSV) of key data elements per critical tracking event, per
  lot or for a date range.
- Settings `RATE_LIMIT_REPORT`, `WEBHOOK_INTERVAL_SECONDS`, `WEBHOOK_TIMEOUT_SECONDS` and
  `WEBHOOK_ALLOW_PRIVATE_NETWORKS`.
- **Docker Hub images** `sadrulemail/authentrace-api` and `sadrulemail/authentrace-web` for amd64
  and arm64, with an SBOM and build provenance, tagged by version (`1.1.0`, `1.1`), by commit and
  `latest`; `docker-compose.hub.yml` runs the stack from them without building.

### Changed

- Units packed in a case can only be shipped, received or sold with the case, until it is unpacked.
- Event `data` can no longer set `sscc`, which only the case workflow writes.
- Session tokens carry an id (`jti`). Tokens issued by 1.0.0 have none and are refused: everyone
  signs in again once after upgrading.
- Database migrations `002` to `007` add account security, reports, product links, integrations,
  aggregation and signed-out sessions; they apply automatically at start-up.
- The API reports the version in its `package.json` (`/v1/meta`, OpenAPI) instead of a fixed one.

## [1.0.0] - 2026-12-05

First release.

### Added

- **Product authentication**: signed GS1 Digital Link QR codes (`/01/{gtin}/10/{lot}/21/{serial}?sig=`)
  ready for the GS1 Sunrise 2027 move to 2D barcodes; public verification page with camera scanning,
  manual entry and GS1 element strings from DataMatrix codes.
- **Counterfeit detection**: risk engine with verdicts (authentic, caution, suspicious, recalled,
  counterfeit) for unknown codes, forged signatures, cloned labels (device count, impossible travel,
  PIN conflicts), market diversion, expiry, cold-chain excursions and unreleased stock.
- **One-time scratch-off PINs** that bind a unit to its first buyer.
- **Traceability ledger**: signed, hash-chained events per lot (commissioned, shipped, received,
  stored, inspected, sold, decommissioned, recalled) with custody rules per organisation type.
- **Blockchain anchoring**: Merkle roots of event batches and lot recalls written to the
  `AuthenticityRegistry` contract (any EVM chain); public proof documents per root.
- **In-browser audit**: the verification page recomputes hashes, signatures and Merkle proofs itself.
- **GS1 EPCIS 2.0** JSON-LD export per lot.
- **Digital Product Passport** templates for pharmaceuticals, garments and food (EU ESPR-aligned).
- **Bilingual consumer experience** in English and Bangla.
- **Partner portal**: dashboard, products, lots, label printing, event recording, recalls, alerts,
  anchors, partner directory and onboarding.
- PostgreSQL with append-only ledger triggers; embedded PGlite for development and tests.
- Docker Compose stack (PostgreSQL, Anvil, API, nginx) and GitHub Actions CI.

[Unreleased]: https://github.com/sadrulemail/authentrace/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/sadrulemail/authentrace/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/sadrulemail/authentrace/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/sadrulemail/authentrace/compare/dbe0b5e...v1.1.0
[1.0.0]: https://github.com/sadrulemail/authentrace/commit/dbe0b5e
