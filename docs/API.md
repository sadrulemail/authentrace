# API guide

The full, always-current reference is the OpenAPI document served by the API itself:

- Interactive docs: `http://localhost:4000/docs` (or `/docs` behind nginx)
- OpenAPI JSON: `http://localhost:4000/docs/json`

This guide covers the concepts and the common flows.

## Conventions

- JSON over HTTPS, under `/v1`. Request bodies are validated; unknown or malformed fields return
  `400 VALIDATION_FAILED` with per-field `details`.
- Authenticated endpoints take `Authorization: Bearer <token>`: either a session token from
  `POST /v1/auth/login`, or an organisation [API key](#api-keys) (`atk_…`).
- Errors share one shape:

  ```json
  { "error": { "code": "FORBIDDEN", "message": "Only the manufacturer can print labels for this lot." } }
  ```

- Lists accept `limit` (1–200, default 50) and `offset`. `/v1/lots` and `/v1/products` return the
  first 500 without them, and the number of matches in the `X-Total-Count` header.
- Rate limits per client IP: `POST /v1/verify` (`RATE_LIMIT_VERIFY`, default 30/min), sign-in
  (`RATE_LIMIT_LOGIN`, default 10/min) and `POST /v1/reports` (`RATE_LIMIT_REPORT`, default 5/min).
  Exceeding them returns `429 RATE_LIMITED`.

## Endpoints

### Public (no sign-in)

| Method | Path                                  | Purpose                                                          |
| ------ | ------------------------------------- | ---------------------------------------------------------------- |
| POST   | `/v1/verify`                          | Verify a unit and record the scan (what every QR scan calls)     |
| POST   | `/v1/reports`                         | Report a problem with a product; returns a reference             |
| POST   | `/v1/ownership/register`              | [Register a sold unit](#owner-registry) to its buyer             |
| POST   | `/v1/ownership/status`                | The owner's view of a unit (needs the owner key)                 |
| POST   | `/v1/ownership/transfer`              | Create a one-time transfer code (owner key)                      |
| POST   | `/v1/ownership/transfer/cancel`       | Cancel the open transfer code (owner key)                        |
| POST   | `/v1/ownership/accept`                | Take a unit over with its transfer code                          |
| POST   | `/v1/ownership/stolen`                | Report a unit stolen, or found again (owner key)                 |
| GET    | `/v1/public/alerts`                   | Recalled lots and live notices (`q`, `kind`, paging)             |
| POST   | `/v1/public/watch`                    | Recall and notice status of up to 50 lots (records no scan)      |
| GET    | `/v1/public/products/:gtin/passport`  | A product's structured passport                                  |
| GET    | `/01/{gtin}[/10/{lot}[/21/{serial}]]` | [GS1 Digital Link resolver](#gs1-digital-link-resolver)          |
| GET    | `/.well-known/gs1resolver`            | Resolver description file                                        |
| GET    | `/v1/public/anchors/:root`            | An anchored Merkle root with all its event hashes                |
| GET    | `/v1/public/organizations/:id`        | An organisation's Ed25519 public key and fingerprint             |
| GET    | `/v1/meta`                            | Platform name, version, verification URL and blockchain settings |
| GET    | `/healthz`                            | Liveness and database check                                      |

### Account and team (people only, not API keys)

| Method | Path                              | Purpose                                                                   |
| ------ | --------------------------------- | ------------------------------------------------------------------------- |
| POST   | `/v1/auth/login`                  | Sign in; returns `{ token, user }`, or `{ mfaRequired: true, challenge }` |
| POST   | `/v1/auth/login/mfa`              | Second step: the challenge plus an authenticator or recovery code         |
| POST   | `/v1/auth/password-reset`         | Email a reset link (202 for any address; 503 without a mail server)       |
| POST   | `/v1/auth/password-reset/confirm` | Choose a new password with the token from the link (204)                  |
| GET    | `/v1/auth/me`                     | The signed-in user and organisation                                       |
| POST   | `/v1/auth/password`               | Change your password; ends your other sessions, returns a new token       |
| POST   | `/v1/auth/logout`                 | Sign out: this token is refused from then on (204)                        |
| POST   | `/v1/auth/sessions/revoke`        | Sign out everywhere else; returns a new token                             |
| POST   | `/v1/auth/mfa/setup`              | Start two-factor setup: secret and `otpauth://` URI                       |
| POST   | `/v1/auth/mfa/enable`             | Confirm with a code; returns one-time recovery codes                      |
| POST   | `/v1/auth/mfa/disable`            | Turn two-factor sign-in off (password and a current code)                 |
| POST   | `/v1/auth/mfa/recovery-codes`     | Replace your recovery codes                                               |
| GET    | `/v1/users`                       | Your organisation's users (administrators)                                |
| POST   | `/v1/users`                       | Add a user with a temporary password (administrators)                     |
| PATCH  | `/v1/users/:id`                   | Change a user's name or role, or deactivate them (administrators)         |
| POST   | `/v1/users/:id/reset-password`    | Issue a new temporary password (administrators)                           |
| GET    | `/v1/audit`                       | Security log (administrators)                                             |
| PATCH  | `/v1/auth/me`                     | Choose your email notifications (`emailTopics`)                           |
| POST   | `/v1/organizations`               | Onboard an organisation and its first admin (platform admins)             |

### Partners

The **Scope** column is what an [API key](#api-keys) needs; signed-in users need none.

| Method | Path                                  | Scope            | Purpose                                                           |
| ------ | ------------------------------------- | ---------------- | ----------------------------------------------------------------- |
| GET    | `/v1/organizations`                   | `read`           | Partner directory                                                 |
| GET    | `/v1/products`                        | `read`           | Products (`category`, `search` filters, paging)                   |
| POST   | `/v1/products`                        | `products:write` | Register a product (manufacturers)                                |
| GET    | `/v1/products/:id`                    | `read`           | One product                                                       |
| PATCH  | `/v1/products/:id`                    | `products:write` | Edit a product's passport and resolver links                      |
| GET    | `/v1/lots`                            | `read`           | Lots visible to you (`status`, `productId`, `packable`, `search`) |
| POST   | `/v1/lots`                            | `lots:write`     | Register a lot: serialises and signs every unit (manufacturers)   |
| GET    | `/v1/lots/:id`                        | `read`           | Lot detail: custody, status counts, full history with proofs      |
| GET    | `/v1/lots/:id/items`                  | `read`           | Units (`status`, `heldByMe` filters)                              |
| GET    | `/v1/lots/:id/labels`                 | `labels:read`    | Signed QR codes (SVG) and PINs for printing (the manufacturer)    |
| POST   | `/v1/lots/:id/events`                 | `events:write`   | Record one custody event, from `shipped` to `returned`            |
| POST   | `/v1/lots/:id/recall`                 | `recalls:write`  | Recall a lot (manufacturer or regulator); published on-chain      |
| GET    | `/v1/lots/:id/nfc-tags`               | `read`           | [Secure NFC tags](#secure-nfc-tags) paired with the lot's units   |
| POST   | `/v1/lots/:id/nfc-tags`               | `lots:write`     | Pair tags with units by UID (the lot's manufacturer)              |
| GET    | `/v1/lots/:id/nfc-tags/encoding`      | `labels:read`    | Tag encoding data and keys (`format=json` or `csv`); audited      |
| GET    | `/v1/units/:gtin/:lot/:serial`        | `read`           | One unit: holder, journey, ownership, NFC tag, scans              |
| POST   | `/v1/units/:gtin/:lot/:serial/events` | `events:write`   | Record a `repaired` or `recycled` unit (sold units)               |
| GET    | `/v1/products/:id/notices`            | `read`           | Counterfeit warnings and safety notices, withdrawn ones included  |
| POST   | `/v1/products/:id/notices`            | `recalls:write`  | Publish a notice (the product's manufacturer or a regulator)      |
| POST   | `/v1/notices/:id/withdraw`            | `recalls:write`  | Take a notice off the public pages                                |
| GET    | `/v1/lots/:id/integrity`              | `read`           | Ledger audit: hashes, links, signatures, proofs, on-chain roots   |
| GET    | `/v1/lots/:id/epcis`                  | `read`           | GS1 EPCIS 2.0 JSON-LD export                                      |
| POST   | `/v1/epcis/capture`                   | `events:write`   | [Record the events of an EPCIS 2.0 document](#epcis)              |
| GET    | `/v1/epcis/events`                    | `read`           | [Query events](#query) as EPCIS 2.0                               |
| GET    | `/v1/shipments`                       | `read`           | [Shipments](#shipments) on their way (`direction`)                |
| GET    | `/v1/shipments/:id`                   | `read`           | One shipment with its serial numbers                              |
| POST   | `/v1/shipments/:id/receive`           | `events:write`   | Receive all of it, or only some `serials`                         |
| POST   | `/v1/shipments/:id/cancel`            | `events:write`   | Take back what has not arrived, or only some `serials`            |
| GET    | `/v1/exports/fsma204`                 | `read`           | [FSMA 204 sortable spreadsheet](#fsma-204-sortable-spreadsheet)   |
| GET    | `/v1/containers`                      | `read`           | [Cases and pallets](#cases-and-pallets) (`status` filter)         |
| POST   | `/v1/containers`                      | `events:write`   | Pack units into a new case or pallet                              |
| GET    | `/v1/containers/:id`                  | `read`           | Contents and history                                              |
| GET    | `/v1/containers/sscc/:sscc`           | `read`           | Look a case up by its scanned SSCC                                |
| GET    | `/v1/containers/:id/label`            | `read`           | Logistic label: SSCC QR code (SVG) and contents                   |
| POST   | `/v1/containers/:id/ship`             | `events:write`   | Ship a case with everything in it                                 |
| POST   | `/v1/containers/:id/receive`          | `events:write`   | Receive a case shipped to you                                     |
| POST   | `/v1/containers/:id/cancel-shipment`  | `events:write`   | Take back a case that has not arrived                             |
| POST   | `/v1/containers/:id/unpack`           | `events:write`   | Unpack a case: its units become loose stock                       |
| GET    | `/v1/reports`                         | `read`           | Consumer reports on your products or stock (`status`, `category`) |
| PATCH  | `/v1/reports/:id`                     | `reports:write`  | Change a report's status, with a note                             |
| GET    | `/v1/stats`                           | `read`           | Dashboard figures                                                 |
| GET    | `/v1/analytics/scans`                 | `read`           | Scans over `days` (30, 90, 365), optionally of one `productId`    |
| GET    | `/v1/alerts`                          | `read`           | Flagged scans (`verdict` filter)                                  |
| GET    | `/v1/anchors`                         | `read`           | Anchored Merkle roots and pending event count                     |
| POST   | `/v1/anchors/run`                     | (people only)    | Anchor pending events now                                         |

### Integrations (administrators, people only)

| Method | Path                                            | Purpose                                        |
| ------ | ----------------------------------------------- | ---------------------------------------------- |
| GET    | `/v1/api-keys`                                  | Your organisation's API keys                   |
| POST   | `/v1/api-keys`                                  | Create a key; the key is in the response, once |
| DELETE | `/v1/api-keys/:id`                              | Revoke a key                                   |
| GET    | `/v1/webhooks`                                  | Webhook endpoints                              |
| POST   | `/v1/webhooks`                                  | Add an endpoint; the secret is returned, once  |
| PATCH  | `/v1/webhooks/:id`                              | Change URL, events, description, or pause      |
| DELETE | `/v1/webhooks/:id`                              | Remove an endpoint                             |
| POST   | `/v1/webhooks/:id/rotate-secret`                | New secret; the old one keeps signing for 24 h |
| POST   | `/v1/webhooks/:id/test`                         | Send a signed `webhook.test` message now       |
| GET    | `/v1/webhooks/:id/deliveries`                   | Recent messages with status and response       |
| POST   | `/v1/webhooks/:id/deliveries/:deliveryId/retry` | Send a message again                           |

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
  \"data\": {\"temperatureC\": 6, \"invoice\": \"INV-2026-1201\"}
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

## Owner registry

A sold unit can be registered to its buyer. Nothing personal is stored: the owner is whoever holds
the **owner key**, a random 32-character key the API returns once and the web app keeps on the phone.

```bash
# Register with the scratch-off PIN (or without a PIN, from the device that claimed it)
curl -s -X POST $API/v1/ownership/register -H 'content-type: application/json' \
  -d '{"gtin":"…","lot":"…","serial":"…","pin":"ABCD-EFGH","deviceId":"…"}'
# → { "registered": true, "ownerNo": 1, "owners": 1, …, "ownerKey": "…" }

# Pass it on: a code valid for 7 days, cancelled after 5 wrong attempts
curl -s -X POST $API/v1/ownership/transfer -d '{"gtin":"…","lot":"…","serial":"…","ownerKey":"…"}'
# → { …, "transferCode": "7KQ2M-X9D4P" }

# The new owner accepts it and gets a new owner key; the old one stops working
curl -s -X POST $API/v1/ownership/accept -d '{"gtin":"…","lot":"…","serial":"…","transferCode":"7KQ2M-X9D4P","deviceId":"…"}'
```

Send the owner key with `/v1/verify` (`ownerKey`) to be recognised as the owner: the scan then says
so, and moves the ownership to that phone. Registration and transfers are signed ledger records
(`owner_registered`, `ownership_transferred`); a return to a shop or recycling ends the ownership.

## Secure NFC tags

NXP NTAG 424 DNA tags compute a new AES-CMAC over their UID and a read counter on every tap
(Secure Unique NFC, AN12196). Pair tags with units, then encode each tag with the URL template and
keys from the encoding file:

```bash
curl -s -X POST $API/v1/lots/$LOT/nfc-tags -H "authorization: Bearer $TOKEN" \
  -d '{"tags":[{"serial":"000001","uid":"04A15C017A2B80"}]}'
curl -s "$API/v1/lots/$LOT/nfc-tags/encoding?format=csv" -H "authorization: Bearer $TOKEN" > tags.csv
```

A tap opens `…/01/{gtin}/10/{lot}/21/{serial}?sig=…&picc_data=…&cmac=…`; the web app sends
`piccData` and `cmac` to `/v1/verify` once, then removes them from the address bar. The verdict
reasons are `NFC_TAG_VERIFIED`, `NFC_TAG_REPLAYED` (a counter already seen: a copied link),
`NFC_TAG_INVALID` (wrong keys or UID: not the original tag) and `NFC_TAG_NOT_PAIRED`.

## Shipments

A shipment is everything one `shipped` record, or one case, still has in transit. It appears when
goods are shipped and disappears when the last unit has arrived or was taken back.

```bash
curl -s "$API/v1/shipments?direction=incoming" -H "authorization: Bearer $TOKEN" \
  | jq '.shipments[] | {id, from: .from.name, units, overdue}'

# Two of the units are missing: receive the others, and they stay on their way
curl -s $API/v1/shipments/$SHIPMENT/receive -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"serials": ["SN000001", "SN000002"]}'
```

- `direction` is `incoming`, `outgoing` or `all`. `overdue` is true after `SHIPMENT_OVERDUE_DAYS`.
- Only the sender can cancel, and only what has not arrived. The goods are then back in its stock.
- A case is received or cancelled as a whole.
- A sold unit that a customer brings back is recorded with `POST /v1/lots/:id/events`, type
  `returned`, by the retailer that sold it. Its serial numbers must be listed.

## Cases and pallets

A case or pallet is a GS1 logistic unit identified by an **SSCC** (AI 00): an extension digit, the
GS1 Company Prefix, a serial reference and a check digit. Packing needs the organisation's GS1
Company Prefix (set when the platform onboards it); SSCCs are then issued in sequence.

```bash
# Lots you can pack from, with the loose units you hold of each ("packableUnits")
curl -s "$API/v1/lots?packable=true" -H "authorization: Bearer $TOKEN" | jq '.[] | {id, lot, packableUnits}'

# Pack 24 units of a lot (or "serials": [...], or neither for every loose unit you hold)
CASE=$(curl -s $API/v1/containers -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{
  \"kind\": \"case\", \"label\": \"Order 4471\",
  \"contents\": [{\"lotId\": \"$LOT\", \"quantity\": 24}]
}" | jq -r .id)

# Ship it; the recipient then calls /receive, and whoever holds it can /unpack it
curl -s $API/v1/containers/$CASE/ship -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"recipientOrgId\": \"$DIST\", \"data\": {\"invoice\": \"INV-2026-1202\"}}" | jq '{sscc, status}'
```

- Packing, shipping, receiving and unpacking append one signed event **per lot inside**, each
  naming the SSCC in `data.sscc`, so every lot's hash chain stays complete.
- Units in a case move only with the case: shipping, receiving or selling them one by one is
  refused until the case is unpacked. Storage and inspection events still apply to them, and a case
  whose last unit is decommissioned is closed.
- The label QR code is the GS1 Digital Link `{PUBLIC_VERIFY_URL}/00/{sscc}`; scanning it opens the
  case in the portal.

## FSMA 204 sortable spreadsheet

The US FDA Food Traceability Rule (21 CFR Part 1, Subpart S) lets FDA ask for an electronic
sortable spreadsheet of the Key Data Elements (KDEs) of each Critical Tracking Event (CTE) within
24 hours (§ 1.1455(c)(3)(ii)). `GET /v1/exports/fsma204` returns it as CSV (UTF-8 with a byte
order mark, so spreadsheet programs open it directly):

- Filters: `lotId`, `gtin` (14 digits), `from` and `to` (inclusive dates, UTC). Without `lotId`,
  only products in the `food` category are included.
- One row per transformation (lot creation), shipping and receiving event of the lots you can see,
  sorted by traceability lot code and time. Units of a cancelled shipment are left out. The TLC is the GS1 element string `(01){GTIN}(10){lot}`.
- Columns: TLC, product description, GTIN, lot, CTE, date, time, quantity and unit of measure, event
  location, immediate previous source (receiving), immediate subsequent recipient (shipping), TLC
  source location, reference document type and number (from `invoice`, `billOfLading`/`bol`,
  `purchaseOrder`/`po`, `asn` or `reference` in event data), SSCC, recording organisation, event ID
  and hash.
- Location descriptions hold the organisation, place and country recorded with each event. The
  rule also asks for a street address and phone number per location; keep those in your partner
  records.
- Cells that a spreadsheet would run as a formula are prefixed with an apostrophe.

## API keys

Administrators create keys under **Integrations** (or `POST /v1/api-keys`) for systems such as an
ERP, WMS or label printer.

- A key looks like `atk_` followed by 43 characters and is shown **once**; only a keyed hash is
  stored. Send it as `Authorization: Bearer atk_…`.
- Each key holds scopes: `read`, `labels:read`, `products:write`, `lots:write`, `events:write`,
  `recalls:write`, `reports:write`. A route that needs a scope the key lacks returns
  `403 INSUFFICIENT_SCOPE`; account, team and integration settings return `403 API_KEY_NOT_ALLOWED`.
- A key acts for its organisation with the rights of the administrator who created it, never more
  than an operator, and only as a viewer when it holds read scopes only. It stops working when it
  expires, is revoked, or its creator is deactivated.

## Webhooks

Endpoints subscribe to `scan.flagged`, `report.created`, `report.updated`, `lot.recalled`,
`shipment.sent` and `shipment.cancelled` (to the receiver) and `shipment.received` (to the sender). An
organisation receives only what it could see in the portal (a recall, for example, reaches the
manufacturer and every partner that held or handled the lot). Platform operators and regulators
receive everything they subscribe to.

```json
{
  "type": "lot.recalled",
  "timestamp": "2026-12-06T09:30:00.000Z",
  "data": {
    "lotId": "…",
    "lot": "AMX-2610R",
    "gtin": "00200001000027",
    "reason": "Out-of-specification dissolution results",
    "portalUrl": "https://verify.example.com/app/lots/…"
  }
}
```

Messages are signed as the
[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
specification describes. Each request has `webhook-id`, `webhook-timestamp` and `webhook-signature`
headers; the signature is `v1,` followed by the base64 HMAC-SHA256 of `{id}.{timestamp}.{body}`,
keyed with the base64-decoded part of the secret after `whsec_`. Verify it with any Standard
Webhooks library, or:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret: string, headers: Record<string, string>, rawBody: string): boolean {
  const id = headers['webhook-id'];
  const timestamp = Number(headers['webhook-timestamp']);
  if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return (headers['webhook-signature'] ?? '').split(' ').some((entry) => {
    const [version, value] = entry.split(',');
    const actual = Buffer.from(value ?? '', 'base64');
    return version === 'v1' && actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
```

- Use `webhook-id` to ignore duplicates: a retry carries the same id and body.
- Any 2xx answer counts as delivered. Other answers and timeouts (`WEBHOOK_TIMEOUT_SECONDS`) are
  retried after 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h and 24 h (with jitter, honouring
  `Retry-After`). Redirects are not followed.
- An endpoint is paused when it answers `410 Gone`, or when every message has failed for about
  three days; fix it and enable it again in the portal.
- After a secret rotation, both secrets sign for 24 hours (two `v1,` entries in the header).
- URLs must use `https` and resolve to public addresses: private, loopback and link-local addresses
  are refused when the endpoint is saved and again when each message is sent.

## GS1 Digital Link resolver

The QR code URLs are also a GS1-conformant resolver for the platform's GTINs:

- `GET /01/{gtin}/10/{lot}/21/{serial}` from a browser opens the verification page.
- `?linkType=gs1:epil` (or any link type the product has, such as `gs1:pip`, `gs1:instructions`,
  `gs1:smpc` or `gs1:certificationInfo`) redirects to that link, choosing the best language from
  `Accept-Language`. A link type the product does not have returns `404` with the linkset.
- `?linkType=linkset` or `Accept: application/linkset+json` returns the RFC 9264 linkset.
- `/.well-known/gs1resolver` describes the resolver.

Manufacturers manage the links per product in the portal (or `PATCH /v1/products/:id`).

## EPCIS

### Capture

`POST /v1/epcis/capture` records events from a partner's own ERP, WMS or track and trace system. The
body is a GS1 EPCIS 2.0 `EPCISDocument` in JSON-LD (`application/ld+json` or `application/json`), up
to 500 events and 8 MB. API keys need the `events:write` scope.

```bash
curl -s $API/v1/epcis/capture -H "authorization: Bearer $KEY" -H 'content-type: application/ld+json' -d "{
  \"@context\": [\"https://ref.gs1.org/standards/epcis/epcis-context.jsonld\"],
  \"type\": \"EPCISDocument\", \"schemaVersion\": \"2.0\", \"creationDate\": \"2026-12-20T09:30:00Z\",
  \"epcisBody\": { \"eventList\": [{
    \"type\": \"ObjectEvent\", \"action\": \"OBSERVE\", \"bizStep\": \"shipping\",
    \"eventID\": \"urn:uuid:1f0c1b7e-6d0e-4a53-9f0a-2f6f6f0f7a11\",
    \"eventTime\": \"2026-12-20T09:15:00Z\", \"eventTimeZoneOffset\": \"+00:00\",
    \"epcList\": [\"https://id.gs1.org/01/00200001000010/21/SN000001\"],
    \"destinationList\": [{ \"type\": \"owning_party\", \"destination\": \"urn:authentrace:org:$DIST\" }],
    \"bizTransactionList\": [{ \"type\": \"po\", \"bizTransaction\": \"PO-4471\" }]
  }] }
}"
```

| `bizStep`                                   | Recorded as                                         |
| ------------------------------------------- | --------------------------------------------------- |
| `shipping`, `departing`                     | `shipped` (needs one receiver in `destinationList`) |
| `receiving`, `arriving`, `accepting`        | `received`                                          |
| `receiving` with the disposition `returned` | `returned`                                          |
| `storing`, `stocking`                       | `stored`                                            |
| `inspecting`                                | `inspected`; the disposition gives pass or fail     |
| `retail_selling`                            | `sold`                                              |
| `decommissioning`, `destroying`             | `decommissioned`                                    |
| `void_shipping`                             | `shipment_cancelled`                                |

- **All or nothing.** Either every event is recorded (`201`, with the ids of the ledger events) or
  none. Events follow the same custody rules as everywhere else; the error names the event.
- **Safe to retry.** An `eventID` your organisation sent before is skipped and listed under
  `duplicates`. Events without an `eventID` cannot be recognised and are recorded again.
- **EPCs**: units as GS1 Digital Link URIs on any domain (`/01/{gtin}/21/{serial}`, with or without
  `/10/{lot}`) or `urn:epc:id:sgtin:…`; cases and pallets as `/00/{sscc}` or `urn:epc:id:sscc:…`,
  which ship, arrive and are cancelled as a whole. One signed event is recorded per lot.
- **Also kept**: `bizTransactionList` (`po`, `desadv`, `bol`, `inv`), `readPoint`, the highest and
  lowest temperature in `sensorElementList`, and the place in `authentrace:location`
  (`{ "name", "country", "lat"?, "lng"? }`).
- **Not accepted**: lot creation, packing, unpacking and recalls, which have their own endpoints;
  `quantityList`; and `errorDeclaration`, because the ledger is append-only.

### Query

`GET /v1/epcis/events` returns the events of the lots you may see as an `EPCISQueryDocument`, in the
order they were recorded. Parameters, all optional:

| Parameter                           | Meaning                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| `GE_eventTime`, `LT_eventTime`      | When it happened: from, and before                                  |
| `GE_recordTime`, `LT_recordTime`    | When it was recorded here: from, and before                         |
| `EQ_bizStep`                        | One or more business steps, separated by `\|`                       |
| `MATCH_epc`                         | One or more units or cases, as EPC URIs (URL-encoded), by `\|`      |
| `perPage` (default 50, at most 200) | Page size. A `Link` header with `rel="next"` points to the next one |

The names follow the EPCIS 2.0 query language, but this is a subset: there are no subscriptions (use
[webhooks](#webhooks)), named queries or other parameters.

### Export of one lot

`GET /v1/lots/:id/epcis` returns an `EPCISDocument` (schema version 2.0) with CBV 2.0 business
steps and dispositions (`shipping` / `in_transit`, `retail_selling` / `retail_sold`, …), unit EPCs
as GS1 Digital Link URIs, ILMD with the lot number and expiry on commissioning, source and
destination parties, geo read points when coordinates were recorded, and `gs1:Temperature` sensor
reports. Handling events are `ObjectEvent`s; packing and unpacking are `AggregationEvent`s with
the case's SSCC (`https://id.gs1.org/00/{sscc}`) as `parentID` and the units as `childEPCs`. Each
event also carries its ledger hash, previous hash, signature and signer key in `authentrace:`
extension fields, so the export stays verifiable outside the platform.
