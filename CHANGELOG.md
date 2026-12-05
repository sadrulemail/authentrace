# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
