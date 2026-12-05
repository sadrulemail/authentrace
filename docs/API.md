# API guide

The full, always-current reference is the OpenAPI document served by the API itself:

- Interactive docs: `http://localhost:4000/docs` (or `/docs` behind nginx)
- OpenAPI JSON: `http://localhost:4000/docs/json`

This guide covers the concepts and the common flows.

## Conventions

- JSON over HTTPS, under `/v1`. Request bodies are validated; unknown or malformed fields return
  `400 VALIDATION_FAILED` with per-field `details`.
- Authenticated endpoints take `Authorization: Bearer <token>` from `POST /v1/auth/login`.
- Errors share one shape:

  ```json
  { "error": { "code": "FORBIDDEN", "message": "Only the manufacturer can print labels for this lot." } }
  ```

- Lists accept `limit` (1–200, default 50) and `offset`.
- Rate limits per client IP: `POST /v1/verify` (`RATE_LIMIT_VERIFY`, default 30/min) and sign-in
  (`RATE_LIMIT_LOGIN`, default 10/min). Exceeding them returns `429 RATE_LIMITED`.

## Endpoints

### Public (no sign-in)

| Method | Path                           | Purpose                                                          |
| ------ | ------------------------------ | ---------------------------------------------------------------- |
| POST   | `/v1/verify`                   | Verify a unit and record the scan (what every QR scan calls)     |
| GET    | `/v1/public/anchors/:root`     | An anchored Merkle root with all its event hashes                |
| GET    | `/v1/public/organizations/:id` | An organisation's Ed25519 public key and fingerprint             |
| GET    | `/v1/meta`                     | Platform name, version, verification URL and blockchain settings |
| GET    | `/healthz`                     | Liveness and database check                                      |

### Partners (sign-in required)

| Method | Path                     | Purpose                                                              |
| ------ | ------------------------ | -------------------------------------------------------------------- |
| POST   | `/v1/auth/login`         | Sign in; returns `{ token, user }`                                   |
| GET    | `/v1/auth/me`            | The signed-in user and organisation                                  |
| GET    | `/v1/organizations`      | Partner directory                                                    |
| POST   | `/v1/organizations`      | Onboard an organisation and its first admin (platform admins)        |
| GET    | `/v1/products`           | Products (`category`, `search` filters)                              |
| POST   | `/v1/products`           | Register a product (manufacturers)                                   |
| GET    | `/v1/products/:id`       | One product                                                          |
| GET    | `/v1/lots`               | Lots visible to you (`status`, `productId` filters)                  |
| POST   | `/v1/lots`               | Register a lot: serialises and signs every unit (manufacturers)      |
| GET    | `/v1/lots/:id`           | Lot detail: custody, status counts, full event history with proofs   |
| GET    | `/v1/lots/:id/items`     | Units (`status`, `heldByMe` filters)                                 |
| GET    | `/v1/lots/:id/labels`    | Signed QR codes (SVG) and PINs for printing (the lot's manufacturer) |
| POST   | `/v1/lots/:id/events`    | Record shipped, received, stored, inspected, sold or decommissioned  |
| POST   | `/v1/lots/:id/recall`    | Recall a lot (manufacturer or regulator); published on-chain         |
| GET    | `/v1/lots/:id/integrity` | Full ledger audit: hashes, links, signatures, proofs, on-chain roots |
| GET    | `/v1/lots/:id/epcis`     | GS1 EPCIS 2.0 JSON-LD export                                         |
| GET    | `/v1/stats`              | Dashboard figures                                                    |
| GET    | `/v1/alerts`             | Flagged scans (`verdict` filter)                                     |
| GET    | `/v1/anchors`            | Anchored Merkle roots and pending event count                        |
| POST   | `/v1/anchors/run`        | Anchor pending events now                                            |

## Flow: from production to a consumer

The examples use the demo data (`SEED_DEMO_DATA=true`, password `Demo#2026`).

```bash
API=http://localhost:4000

# 1. Sign in as the manufacturer
TOKEN=$(curl -s $API/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"qa@riverstone.test","password":"Demo#2026"}' | jq -r .token)

# 2. Register a lot of 100 units of a product
PRODUCT=$(curl -s $API/v1/products -H "authorization: Bearer $TOKEN" | jq -r '.[0].id')
LOT=$(curl -s $API/v1/lots -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{
  \"productId\": \"$PRODUCT\", \"lot\": \"NPC-2701A\", \"quantity\": 100,
  \"manufacturedOn\": \"2026-12-01\", \"expiresOn\": \"2028-11-30\",
  \"facility\": \"Plant 2, Gazipur\", \"originCountry\": \"BD\", \"targetMarket\": \"BD\"
}" | jq -r .id)

# 3. Fetch printable labels (signed Digital Link URL, QR SVG and PIN per unit)
curl -s "$API/v1/lots/$LOT/labels?limit=2" -H "authorization: Bearer $TOKEN" | jq '.labels[] | {serial, url, pin}'

# 4. Ship ten units to a distributor
DIST=$(curl -s $API/v1/organizations -H "authorization: Bearer $TOKEN" | jq -r '.[] | select(.type=="distributor") | .id' | head -1)
curl -s $API/v1/lots/$LOT/events -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{
  \"type\": \"shipped\", \"recipientOrgId\": \"$DIST\",
  \"serials\": [\"SN000001\",\"SN000002\",\"SN000003\",\"SN000004\",\"SN000005\",
                \"SN000006\",\"SN000007\",\"SN000008\",\"SN000009\",\"SN000010\"],
  \"location\": {\"name\": \"Gazipur plant\", \"country\": \"BD\"},
  \"data\": {\"temperatureC\": 6, \"reference\": \"INV-2026-1201\"}
}" | jq '{type, itemCount, hash}'
```

The distributor then records `received` (without serials: everything shipped to it), and later
ships to a retailer, which records `received` and `sold`.

### Verify a unit

```bash
curl -s $API/v1/verify -H 'content-type: application/json' -d '{
  "gtin": "00200001000010", "lot": "NPC-2701A", "serial": "SN000001",
  "signature": "<sig from the label URL>", "deviceId": "docs-example-device-1"
}' | jq '{verdict, summary, reasons: [.reasons[].code]}'
```

Add `"pin": "XXXX-XXXX"` to register the unit to this device. A later claim of the same PIN from
another device returns `counterfeit` with `PIN_ALREADY_CLAIMED`.

### Check a proof yourself

Every event in a verify response or lot detail carries `hash`, `payload`, `signature`,
`merkleProof` and `anchor.merkleRoot`. With `@authentrace/core`:

```ts
import { computeEventHash, verifyEventSignature, verifyMerkleProof } from '@authentrace/core';

const ok =
  computeEventHash(event.payload) === event.hash &&
  verifyEventSignature(event.hash, event.signature, event.payload.actor.publicKey) &&
  verifyMerkleProof(event.hash, event.merkleProof, event.anchor.merkleRoot);
```

Then confirm the root on-chain with `AuthenticityRegistry.isAnchored(root)` or
`verifyEvent(root, eventHash, proof)`.

## EPCIS export

`GET /v1/lots/:id/epcis` returns an `EPCISDocument` (schema version 2.0) of `ObjectEvent`s with
CBV 2.0 business steps and dispositions (`shipping` / `in_transit`, `retail_selling` /
`retail_sold`, …), unit EPCs as GS1 Digital Link URIs, ILMD with the lot number and expiry on
commissioning, source and destination parties, geo read points when coordinates were recorded, and
`gs1:Temperature` sensor reports. Each event also carries its ledger hash, previous hash, signature
and signer key in `authentrace:` extension fields, so the export stays verifiable outside the
platform.
