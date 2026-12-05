# Architecture

AuthenTrace answers two questions for anyone holding a product: **is this unit genuine?** and
**where has it been?** It does so with three layers of evidence, each checkable without trusting
the platform operator.

1. **Signed identity.** Every unit's QR code carries the manufacturer's Ed25519 signature.
2. **Signed history.** Every supply chain step is a signed, hash-chained event.
3. **Public timestamp.** Batches of event hashes are anchored on a blockchain as Merkle roots.

## System overview

```mermaid
flowchart LR
  subgraph Partners
    M[Manufacturer]
    D[Distributor / logistics]
    R[Retailer]
    G[Regulator]
  end
  C[Consumer phone]

  subgraph Platform
    W[Web app<br/>React · Vite]
    A[API<br/>Fastify · Zod]
    DB[(PostgreSQL<br/>append-only ledger)]
    K[KeyVault<br/>AES-256-GCM · HKDF]
    S[Anchoring scheduler]
  end
  BC[[AuthenticityRegistry<br/>EVM smart contract]]

  M & D & R & G -->|portal| W
  C -->|scan QR → GS1 Digital Link| W
  W -->|/v1 JSON| A
  A --> DB
  A --> K
  S -->|Merkle roots| BC
  A -->|recalls| BC
```

| Component      | Path            | Responsibility                                                                                                     |
| -------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Core library   | `packages/core` | Canonical JSON, hashing, Ed25519, Merkle trees, GS1 parsing, EPCIS mapping, risk rules. Shared by API and browser. |
| API            | `apps/api`      | Authentication, organisations, products, lots, custody, verification, anchoring, insights.                         |
| Web app        | `apps/web`      | Public verification page (English and Bangla) and the partner portal.                                              |
| Smart contract | `contracts`     | `AuthenticityRegistry`: anchored roots, lot recalls, on-chain proof verification.                                  |

The same `@authentrace/core` code runs on the server and in the browser, so the consumer's phone
repeats the server's checks with identical rules.

## Identity: GS1 Digital Link

Each unit is identified by GTIN (AI 01), lot (AI 10) and serial number (AI 21), the identifiers
required for serialised pharmaceuticals and carried by the 2D codes of GS1's Sunrise 2027
transition. The QR code encodes a GS1 Digital Link URI:

```
https://verify.example.com/01/00200001000010/10/NPC-2611A/21/SN000001?sig=<Ed25519 signature, base64url>
```

- Any phone camera opens it; any GS1-conformant resolver can route it.
- `sig` signs `authentrace/item/v1` + GTIN + lot + serial with the manufacturer's key. A code
  invented by a counterfeiter fails this check before the database is even consulted.
- The verify page also accepts GS1 element strings from DataMatrix codes, for example
  `(01)00200001000010(17)271231(10)NPC-2611A(21)SN000001`.

## The ledger

Every change in a unit's life is an event. Events follow GS1 EPCIS 2.0 / CBV 2.0 business steps.

| Event            | Who may record it                           | Effect on units                    |
| ---------------- | ------------------------------------------- | ---------------------------------- |
| `commissioned`   | Manufacturer (when registering a lot)       | Units exist, held by manufacturer  |
| `shipped`        | Current custodian                           | In transit to the named recipient  |
| `received`       | The recipient of a shipment                 | Custody passes to the recipient    |
| `stored`         | Current custodian                           | No status change                   |
| `inspected`      | Custodian or regulator                      | No status change (pass/fail noted) |
| `sold`           | Retailer holding the unit                   | Sold to a consumer                 |
| `decommissioned` | Custodian or regulator                      | Code must never be seen again      |
| `recalled`       | Manufacturer or regulator (recall endpoint) | Every unit of the lot recalled     |

### Hashing and signing

```
payload   = { v: 1, gtin, lot, type, actor {id, name, publicKey}, recipient, occurredAt,
              location, data, serials (sorted), prevHash }
hash      = SHA-256( RFC 8785 canonical JSON of payload )
signature = Ed25519( "authentrace/event/v1" + hash, actor's secret key )
```

- **Per-lot hash chain.** `prevHash` is the hash of the lot's previous event (the zero hash for the
  first). Removing, reordering or editing an event breaks every later link.
- **Domain separation.** Event and item signatures use different prefixes, so one can never be
  replayed as the other.
- **Append-only storage.** PostgreSQL triggers reject updates to an event's payload, hash,
  signature or link, and reject deletes from `events`, `event_items` and `anchors`.
- **No forks.** Recording an event locks the lot row (`SELECT … FOR UPDATE`), so two partners
  writing at once cannot both extend the same head.

### Anchoring

```mermaid
sequenceDiagram
  participant S as Scheduler (every ANCHOR_INTERVAL_SECONDS)
  participant DB as PostgreSQL
  participant C as AuthenticityRegistry
  S->>DB: up to ANCHOR_MAX_EVENTS unanchored events, in order
  S->>S: leaves = keccak256(eventHash), sorted-pair Merkle tree
  S->>C: anchor(root, eventCount, metadataURI)
  C-->>S: RootAnchored(root, sequence)
  S->>DB: store root, tx hash, block; each event's proof
```

- Only 32-byte roots go on-chain: commercial data stays private and gas cost is flat per batch.
- The tree matches OpenZeppelin's `MerkleProof`, so `verifyEvent(root, eventHash, proof)` on the
  contract, the browser and the API all agree.
- `GET /v1/public/anchors/:root` publishes every event hash under a root, so anyone can rebuild it.
- With `CHAIN_MODE=disabled`, roots are still computed and stored (status `offchain`).

## Verification and the risk engine

```mermaid
sequenceDiagram
  participant P as Consumer phone
  participant W as Web app
  participant A as API
  P->>W: open the Digital Link URL
  W->>A: POST /v1/verify {gtin, lot, serial, sig, deviceId, location?}
  A->>A: check signature, load unit, lot, journey and scan history
  A->>A: assessRisk() gives a verdict and reasons
  A-->>W: verdict, product, passport, journey with proofs
  W->>W: auditInBrowser() recomputes hashes, signatures, Merkle proofs
  P->>W: optional scratch-off PIN
  W->>A: POST /v1/verify {…, pin}
```

The verdict is the most severe reason found:

| Verdict       | Reasons                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `counterfeit` | `UNKNOWN_CODE`, `INVALID_SIGNATURE`, `CODE_DECOMMISSIONED`, `PIN_ALREADY_CLAIMED`                                 |
| `recalled`    | `BATCH_RECALLED`                                                                                                  |
| `suspicious`  | `CLONE_SUSPECTED` (more than `RISK_MAX_DEVICES` devices), `IMPOSSIBLE_TRAVEL`, `MARKET_DIVERSION`, `PIN_MISMATCH` |
| `caution`     | `EXPIRED`, `TEMPERATURE_EXCURSION` (outside the product's storage range), `NOT_RELEASED_FOR_SALE`                 |
| `authentic`   | `GENUINE_CODE`, `FIRST_VERIFICATION`, `PIN_CLAIMED`, `PIN_CONFIRMED`, `SIGNATURE_NOT_CHECKED`                     |

Every scan is stored, with the device id as an HMAC and coordinates rounded to about 1 km. Flagged
scans appear as alerts for the manufacturer (including unknown serials under its GTINs), for the
organisations currently holding the units, and for regulators.

## Access control

| Organisation type          | Can                                                                          |
| -------------------------- | ---------------------------------------------------------------------------- |
| `platform`                 | Onboard partner organisations; see every lot and scan                        |
| `manufacturer`             | Register products and lots, print labels, record events, recall its own lots |
| `distributor`, `logistics` | Receive, store, inspect, ship and decommission the units they hold           |
| `retailer`                 | The above, plus sell to consumers                                            |
| `regulator`                | See every lot and scan, inspect, decommission and recall                     |

Within an organisation, users are `admin`, `operator` or `viewer` (read-only). A partner sees a lot
once it has handled, held or been sent units of it. Lot attributes are never public.

## Data model

```mermaid
erDiagram
  organizations ||--o{ users : employs
  organizations ||--o{ products : makes
  products ||--o{ batches : "produced in"
  batches ||--o{ items : contains
  batches ||--o{ events : "history of"
  events ||--o{ event_items : covers
  items ||--o{ event_items : "appears in"
  anchors ||--o{ events : "Merkle root of"
  items ||--o{ scans : "scanned as"
```

`batches` is the database name for lots. `settings` holds platform state such as the registry
address chosen by auto-deploy. The schema is in `apps/api/src/db/schema.ts` and is applied by
versioned migrations at start-up.

## Standards alignment

| Standard or regulation              | How AuthenTrace supports it                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| GS1 Digital Link, Sunrise 2027      | QR codes are Digital Link URIs carrying GTIN, lot and serial                         |
| GS1 EPCIS 2.0 / CBV 2.0             | Event model follows CBV business steps; `GET /v1/lots/:id/epcis` exports JSON-LD     |
| EU ESPR Digital Product Passport    | Category templates, e.g. textiles: fibre composition, recycled content, care, repair |
| US DSCSA, EU FMD, DGDA (Bangladesh) | Serialised units, verification at the point of sale, recall propagation              |
| US FSMA 204                         | Key tracking events with lot codes, locations and temperatures                       |

AuthenTrace provides the data and evidence these frameworks ask for. Compliance itself depends on
how an operator deploys and runs it.
