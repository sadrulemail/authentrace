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

| Event                | Who may record it                           | Effect on units                             |
| -------------------- | ------------------------------------------- | ------------------------------------------- |
| `commissioned`       | Manufacturer (when registering a lot)       | Units exist, held by manufacturer           |
| `shipped`            | Current custodian                           | In transit to the named recipient           |
| `shipment_cancelled` | The sender, until the goods arrive          | Back in the sender's stock                  |
| `received`           | The recipient of a shipment                 | Custody passes to the recipient             |
| `stored`             | Current custodian                           | No status change                            |
| `inspected`          | Custodian or regulator                      | No status change (pass/fail noted)          |
| `sold`               | Retailer holding the unit                   | Sold to a consumer                          |
| `returned`           | The retailer that sold the unit             | Back in stock; scan history and PIN restart |
| `decommissioned`     | Custodian or regulator                      | Code must never be seen again               |
| `recalled`           | Manufacturer or regulator (recall endpoint) | Every unit of the lot recalled              |

Events reach the ledger through the portal, the JSON API or an EPCIS 2.0 document
(`services/epcis-capture.ts`). All of them end in the same `CustodyService`, so one set of rules
applies. An EPCIS document locks every lot it touches first, in id order, and is recorded in one
transaction; the partner's event ids are kept in `epcis_captures`, which makes a repeat harmless.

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
- **Append-only storage.** PostgreSQL triggers reject updates to a recorded event (only its anchor
  is added, once), and reject deletes and truncates of `events`, `event_items` and `anchors`.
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

| Verdict       | Reasons                                                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `counterfeit` | `UNKNOWN_CODE`, `INVALID_SIGNATURE`, `CODE_DECOMMISSIONED`, `CODE_RECYCLED`, `PIN_ALREADY_CLAIMED`, `NFC_TAG_INVALID`                                                          |
| `recalled`    | `BATCH_RECALLED`                                                                                                                                                               |
| `suspicious`  | `CLONE_SUSPECTED` (more than `RISK_MAX_DEVICES` devices), `IMPOSSIBLE_TRAVEL`, `MARKET_DIVERSION`, `PIN_MISMATCH`, `NFC_TAG_REPLAYED`, `NFC_TAG_NOT_PAIRED`, `REPORTED_STOLEN` |
| `caution`     | `EXPIRED`, `TEMPERATURE_EXCURSION` (outside the product's storage range), `NOT_RELEASED_FOR_SALE`, `PIN_PREVIOUS_OWNER`                                                        |
| `authentic`   | `GENUINE_CODE`, `FIRST_VERIFICATION`, `PIN_CLAIMED`, `PIN_CONFIRMED`, `SIGNATURE_NOT_CHECKED`, `NFC_TAG_VERIFIED`, `OWNER_VERIFIED`                                            |

The result also carries the product's structured passport, the recall's risk level and advice,
live counterfeit warnings and safety notices about the product, the unit's ownership as this phone
sees it, and the NFC check.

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
| `regulator`                | See every lot and scan, inspect, decommission, recall and publish notices    |
| `service`                  | Look up sold units by code; record repairs and recycling on them             |

Within an organisation, users are `admin`, `operator` or `viewer` (read-only). A partner sees a lot
once it has handled, held or been sent units of it. Lot attributes are never public.

### Sessions and accounts

Session tokens are short-lived JWTs that carry a session version and their own id (`jti`). Every
request also reads the account, so deactivating a user, a password change, a reset or "sign out
everywhere" (each of which raises the version) ends existing sessions at once, and a role change
applies to the next request. Signing out lists the token's id in `revoked_tokens` until the token
would have expired, so a copied token stops working when its owner signs out.
Two-factor sign-in uses TOTP (RFC 6238) with a one-time recovery-code set; a used time step cannot
be replayed. Repeated failed sign-ins lock the account for a while, and security-relevant actions
are written to an append-only `audit_log`.

### API keys

Organisation API keys (`atk_…`) are stored as a keyed hash (HMAC under a key derived from the
platform master key). Routes opt in to API keys by declaring the scope they need
(`config.apiKeyScope`); every other route refuses them, so keys can never reach account, team or
integration settings. A key acts with its creator's rights, capped at operator (viewer for
read-only keys), and stops working when its creator is deactivated.

## Webhooks

```mermaid
flowchart LR
  A["Change<br/>(recall, flagged scan, report)"] -->|same transaction| O[("webhook_deliveries<br/>outbox")]
  O --> D["Dispatcher<br/>lease + SKIP LOCKED"] -->|signed POST| E["Partner endpoint"]
  D -->|2xx| OK["delivered"]
  D -->|error, timeout| R["retry later<br/>(9 retries, about 3 days)"]
```

- **Transactional outbox**: the message row is written in the same database transaction as the
  change it reports, so a rolled-back change sends nothing and a committed one is never lost. The
  body is stored once, so retries send (and sign) the same bytes.
- **Dispatcher**: claims due rows with `FOR UPDATE SKIP LOCKED` and a 2-minute lease, so several API
  instances can run it side by side; an instance that dies mid-send releases its rows when the
  lease runs out.
- **Signatures** follow Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`,
  HMAC-SHA256). Secrets are encrypted at rest; after a rotation the old secret signs alongside the
  new one for a day.
- **Audience**: each organisation is sent only what it may see in the portal.
- **SSRF guard**: URLs must be `https` without credentials, and may not name `localhost` or a
  private IP. At send time the connection is made through a DNS lookup that refuses non-public
  addresses (loopback, private, CGNAT, link-local, multicast, reserved, NAT64, 6to4 and Teredo,
  and IPv4-mapped IPv6 forms), which also defeats DNS rebinding. Redirects are not followed.

## Email

With `SMTP_URL` set, the same events reach people by email. `Notifier` writes webhook messages and
emails in the transaction of the change; `EmailService` sends them from its own outbox (`emails`)
with the same lease, up to five retries over about eight hours, and removes the text of a finished
message. Each user picks topics (`users.email_topics`). Flagged scans and consumer reports send at
most one email an hour per product, and nothing an anonymous visitor typed is repeated in an email.

## Cases and pallets

A case or pallet (`containers`) has an SSCC built from its packer's GS1 Company Prefix and a
per-organisation counter. Units point to the case they are in (`items.container_id`). Packing,
shipping, receiving and unpacking a case append one signed event per lot inside, each carrying the
SSCC in `data.sscc`; the per-lot hash chains are unchanged and EPCIS exports turn packing into
`AggregationEvent`s. Workflows lock the lots (in id order) before the case, the same order as a
single-lot decommission, so concurrent operations cannot deadlock.

## After the sale

- **Ownership** (`ownerships`): one open row per unit with the owner number, an HMAC of the owner
  key, the bound device (HMAC) and an optional transfer code (HMAC, expiry, attempt count). The
  ledger records `owner_registered` and `ownership_transferred`, signed by the platform organisation
  and carrying only the owner number. `returned` and `recycled` close the open row.
- **Secure NFC tags** (`nfc_tags`): unit, UID, last accepted read counter and tap. Keys are not
  stored: each is derived from the master key (HKDF `authentrace/nfc/v1`, then HMAC of the
  organisation and UID), so the encoding file can be produced again. A tap is accepted only with a
  counter above the last one (`UPDATE … WHERE read_counter < $2`), which makes replays fail even
  under concurrent taps; reloading the same tap on the same phone within 30 minutes stays verified.
- **Repairs and recycling** are custody-free events on sold units: `repaired` keeps the unit sold,
  `recycled` decommissions it with `data.endOfLife = recycled`.
- **Notices** (`product_notices`) belong to a product and its publisher, and are withdrawn rather
  than deleted.
- **Passport** (`products.passport`, JSON): validated by a strict schema, plus cross-field checks in
  `packages/core/src/passport.ts` (shares at most 100 %, no repeated materials, CAS check digits).

## Data model

```mermaid
erDiagram
  organizations ||--o{ users : employs
  users ||--o{ revoked_tokens : "signs out"
  organizations ||--o{ products : makes
  products ||--o{ batches : "produced in"
  batches ||--o{ items : contains
  batches ||--o{ events : "history of"
  events ||--o{ event_items : covers
  items ||--o{ event_items : "appears in"
  anchors ||--o{ events : "Merkle root of"
  items ||--o{ scans : "scanned as"
  containers ||--o{ items : packs
  organizations ||--o{ containers : "packed by"
  items ||--o{ reports : "reported in"
  reports ||--o{ report_updates : "case file"
  organizations ||--o{ api_keys : issues
  organizations ||--o{ webhooks : subscribes
  webhooks ||--o{ webhook_deliveries : sends
  users ||--o{ emails : "are sent"
  organizations ||--o{ epcis_captures : "sent in"
  items ||--o{ ownerships : "owned through"
  items ||--o| nfc_tags : "carries"
  products ||--o{ product_notices : "warned about in"
```

`batches` is the database name for lots. `settings` holds platform state such as the registry
address chosen by auto-deploy. The schema is in `apps/api/src/db/schema.ts` and is applied by
versioned migrations at start-up.

## Standards alignment

| Standard or regulation              | How AuthenTrace supports it                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| GS1 Digital Link, Sunrise 2027      | QR codes are Digital Link URIs carrying GTIN, lot and serial                                            |
| GS1 EPCIS 2.0 / CBV 2.0             | Event model follows CBV business steps; JSON-LD capture, queries and export                             |
| GS1 Digital Link resolver           | `linkType` redirects, RFC 9264 linksets, `/.well-known/gs1resolver`                                     |
| GS1 SSCC (AI 00)                    | Cases and pallets with SSCCs, Digital Link labels, EPCIS aggregation events                             |
| Standard Webhooks                   | Signed webhook messages with ids and timestamps, secret rotation                                        |
| EU ESPR Digital Product Passport    | Materials, substances of concern, packaging, repairability, end of life; per-unit repairs and ownership |
| NXP NTAG 424 DNA (SUN, AN12196)     | Secure NFC tags: AES-CMAC one-time codes checked against a monotonic read counter                       |
| US DSCSA, EU FMD, DGDA (Bangladesh) | Serialised units, verification at the point of sale, recall propagation                                 |
| US FSMA 204                         | CTEs with key data elements; sortable spreadsheet export (`/v1/exports/fsma204`)                        |

AuthenTrace provides the data and evidence these frameworks ask for. Compliance itself depends on
how an operator deploys and runs it.
