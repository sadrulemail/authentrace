# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/sadrulemail/authentrace/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/sadrulemail/authentrace/compare/dbe0b5e...v1.1.0
[1.0.0]: https://github.com/sadrulemail/authentrace/commit/dbe0b5e
