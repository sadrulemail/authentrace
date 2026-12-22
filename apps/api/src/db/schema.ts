/**
 * Database migrations, applied in order and recorded in `schema_migrations`.
 * Never edit a released migration: add a new one.
 */
export const MIGRATIONS: ReadonlyArray<{ id: string; sql: string }> = [
  {
    id: '001_initial_schema',
    sql: /* sql */ `
CREATE TABLE organizations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  type                 text NOT NULL CHECK (type IN ('platform', 'manufacturer', 'distributor', 'logistics', 'retailer', 'regulator')),
  country              char(2) NOT NULL,
  gs1_company_prefix   text CHECK (gs1_company_prefix ~ '^[0-9]{6,12}$'),
  public_key           text NOT NULL UNIQUE,
  encrypted_secret_key text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations (id),
  email         text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  password_hash text NOT NULL,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE INDEX users_org_idx ON users (org_id);

CREATE TABLE products (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations (id),
  gtin        char(14) NOT NULL UNIQUE,
  name        text NOT NULL,
  category    text NOT NULL CHECK (category IN ('pharmaceutical', 'garment', 'food', 'other')),
  description text NOT NULL DEFAULT '',
  attributes  jsonb NOT NULL DEFAULT '{}',
  image_url   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_org_idx ON products (org_id);

CREATE TABLE batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES products (id),
  lot             text NOT NULL,
  quantity        integer NOT NULL CHECK (quantity > 0),
  manufactured_on date NOT NULL,
  expires_on      date CHECK (expires_on IS NULL OR expires_on > manufactured_on),
  facility        text NOT NULL,
  origin_country  char(2) NOT NULL,
  target_market   char(2),
  attributes      jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recalled')),
  recall_reason   text,
  recalled_at     timestamptz,
  recall_tx_hash  text,
  head_hash       text NOT NULL,
  event_count     integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, lot)
);
CREATE INDEX batches_product_idx ON batches (product_id);

CREATE TABLE items (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id                 uuid NOT NULL REFERENCES batches (id),
  serial                   text NOT NULL,
  status                   text NOT NULL CHECK (status IN ('commissioned', 'in_transit', 'in_stock', 'sold', 'decommissioned')),
  custodian_org_id         uuid NOT NULL REFERENCES organizations (id),
  pending_recipient_org_id uuid REFERENCES organizations (id),
  signature                text NOT NULL,
  claimed_at               timestamptz,
  claimed_device_hash      text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id, serial)
);
CREATE INDEX items_batch_status_idx ON items (batch_id, status);
CREATE INDEX items_custodian_idx ON items (custodian_org_id);
CREATE INDEX items_pending_idx ON items (pending_recipient_org_id) WHERE pending_recipient_org_id IS NOT NULL;

CREATE TABLE anchors (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merkle_root      text NOT NULL UNIQUE,
  event_count      integer NOT NULL CHECK (event_count > 0),
  first_seq        bigint NOT NULL,
  last_seq         bigint NOT NULL,
  status           text NOT NULL CHECK (status IN ('onchain', 'offchain')),
  network          text NOT NULL,
  chain_id         integer,
  contract_address text,
  tx_hash          text,
  block_number     bigint,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  batch_id         uuid NOT NULL REFERENCES batches (id),
  type             text NOT NULL CHECK (type IN ('commissioned', 'shipped', 'received', 'stored', 'inspected', 'sold', 'decommissioned', 'recalled')),
  actor_org_id     uuid NOT NULL REFERENCES organizations (id),
  recipient_org_id uuid REFERENCES organizations (id),
  recorded_by      uuid REFERENCES users (id),
  occurred_at      timestamptz NOT NULL,
  item_count       integer NOT NULL CHECK (item_count > 0),
  payload          jsonb NOT NULL,
  hash             text NOT NULL UNIQUE,
  prev_hash        text NOT NULL,
  signature        text NOT NULL,
  anchor_id        uuid REFERENCES anchors (id),
  merkle_index     integer,
  merkle_proof     jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_batch_idx ON events (batch_id, seq);
CREATE INDEX events_unanchored_idx ON events (seq) WHERE anchor_id IS NULL;
CREATE INDEX events_actor_idx ON events (actor_org_id);
CREATE INDEX events_recipient_idx ON events (recipient_org_id);

CREATE TABLE event_items (
  event_id uuid NOT NULL REFERENCES events (id),
  item_id  uuid NOT NULL REFERENCES items (id),
  PRIMARY KEY (event_id, item_id)
);
CREATE INDEX event_items_item_idx ON event_items (item_id);

CREATE TABLE scans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid REFERENCES items (id),
  gtin             text NOT NULL,
  lot              text,
  serial           text,
  verdict          text NOT NULL,
  reasons          jsonb NOT NULL,
  signature_status text NOT NULL,
  device_hash      text NOT NULL,
  country          char(2),
  lat              double precision,
  lng              double precision,
  user_agent       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scans_item_idx ON scans (item_id, created_at);
CREATE INDEX scans_gtin_idx ON scans (gtin, created_at DESC);
CREATE INDEX scans_flagged_idx ON scans (created_at DESC) WHERE verdict IN ('suspicious', 'counterfeit');

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The ledger is append-only. These triggers stop the application (or a careless script) from
-- rewriting history; the hash chain and the on-chain anchors catch anyone who disables them.
CREATE FUNCTION forbid_event_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.hash IS DISTINCT FROM OLD.hash
     OR NEW.prev_hash IS DISTINCT FROM OLD.prev_hash
     OR NEW.signature IS DISTINCT FROM OLD.signature
     OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at THEN
    RAISE EXCEPTION 'supply chain events are append-only';
  END IF;
  IF OLD.anchor_id IS NOT NULL AND NEW.anchor_id IS DISTINCT FROM OLD.anchor_id THEN
    RAISE EXCEPTION 'an anchored event cannot be moved to another anchor';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER events_append_only BEFORE UPDATE ON events
  FOR EACH ROW EXECUTE FUNCTION forbid_event_rewrite();

CREATE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows of % cannot be deleted', TG_TABLE_NAME;
END
$$;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER event_items_no_delete BEFORE DELETE ON event_items FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER anchors_no_delete BEFORE DELETE ON anchors FOR EACH ROW EXECUTE FUNCTION forbid_delete();
`,
  },
  {
    id: '002_account_security',
    sql: /* sql */ `
-- session_version is copied into every session token; raising it ends all of the user's sessions.
ALTER TABLE users
  ADD COLUMN active               boolean NOT NULL DEFAULT true,
  ADD COLUMN session_version      integer NOT NULL DEFAULT 0,
  ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN password_changed_at  timestamptz,
  ADD COLUMN failed_logins        integer NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  ADD COLUMN locked_until         timestamptz,
  ADD COLUMN totp_secret          text,
  ADD COLUMN totp_pending_secret  text,
  ADD COLUMN totp_enabled_at      timestamptz,
  ADD COLUMN totp_last_step       bigint,
  ADD COLUMN recovery_codes       jsonb NOT NULL DEFAULT '[]';

-- Security-relevant actions: sign-ins, second factors, team changes, integrations.
CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         uuid REFERENCES organizations (id),
  user_id        uuid REFERENCES users (id),
  action         text NOT NULL,
  target_user_id uuid REFERENCES users (id),
  details        jsonb NOT NULL DEFAULT '{}',
  ip             text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_idx ON audit_log (org_id, id DESC);

CREATE FUNCTION forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows of % cannot be changed', TG_TABLE_NAME;
END
$$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_delete();
`,
  },
  {
    id: '003_consumer_reports',
    sql: /* sql */ `
-- Problems consumers report from the verification page. The code is stored as scanned; the
-- product, unit and the reporter's own latest scan of it are linked when they can be resolved.
CREATE TABLE reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text NOT NULL UNIQUE CHECK (reference ~ '^R-[0-9A-Z]{8}$'),
  gtin                text NOT NULL,
  lot                 text,
  serial              text,
  product_id          uuid REFERENCES products (id),
  manufacturer_org_id uuid REFERENCES organizations (id),
  item_id             uuid REFERENCES items (id),
  scan_id             uuid REFERENCES scans (id),
  verdict             text,
  category            text NOT NULL CHECK (category IN ('suspected_counterfeit', 'damaged_packaging', 'quality_defect', 'adverse_reaction', 'expired', 'other')),
  description         text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 2000),
  purchase_place      text CHECK (char_length(purchase_place) <= 200),
  purchased_on        date,
  contact             text CHECK (char_length(contact) <= 200),
  lang                text NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'bn')),
  device_hash         text NOT NULL,
  country             char(2),
  status              text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'investigating', 'resolved', 'dismissed')),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_manufacturer_idx ON reports (manufacturer_org_id, created_at DESC);
CREATE INDEX reports_item_idx ON reports (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX reports_device_idx ON reports (device_hash, created_at DESC);
CREATE INDEX reports_open_idx ON reports (created_at DESC) WHERE status IN ('new', 'investigating');

-- Every status change with its note: the case file of a report. Append-only, like the reports
-- themselves (adverse reaction reports in particular must never disappear).
CREATE TABLE report_updates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id  uuid NOT NULL REFERENCES reports (id),
  status     text NOT NULL CHECK (status IN ('new', 'investigating', 'resolved', 'dismissed')),
  note       text CHECK (char_length(note) <= 2000),
  user_id    uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_updates_report_idx ON report_updates (report_id, id);

CREATE TRIGGER reports_no_delete BEFORE DELETE ON reports FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER report_updates_no_update BEFORE UPDATE ON report_updates FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER report_updates_no_delete BEFORE DELETE ON report_updates FOR EACH ROW EXECUTE FUNCTION forbid_delete();
`,
  },
  {
    id: '004_product_links',
    sql: /* sql */ `
-- GS1 Digital Link resolver records: [{ type, href, title, lang? }], published at /01/{gtin}?linkType=...
ALTER TABLE products
  ADD COLUMN links      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(links) = 'array'),
  ADD COLUMN updated_at timestamptz;
`,
  },
  {
    id: '005_integrations',
    sql: /* sql */ `
-- Organisation API keys for systems (ERP, WMS, label printers). Only a keyed hash of each key is
-- stored: the key itself is shown once, when it is created. A key acts with the rights of the
-- administrator who created it, capped by its scopes, and stops working when they are deactivated.
CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations (id),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  prefix       text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  scopes       text[] NOT NULL,
  created_by   uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  revoked_by   uuid REFERENCES users (id),
  CONSTRAINT api_keys_scopes_valid CHECK (
    cardinality(scopes) > 0
    AND scopes <@ ARRAY['read', 'labels:read', 'products:write', 'lots:write', 'events:write', 'recalls:write', 'reports:write']
  )
);
CREATE INDEX api_keys_org_idx ON api_keys (org_id, created_at DESC);

-- Webhook endpoints. Signing secrets are encrypted with the platform key (they must be usable to
-- sign); after a rotation the previous secret keeps signing alongside the new one for a day.
CREATE TABLE webhooks (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES organizations (id),
  url                        text NOT NULL CHECK (char_length(url) <= 500),
  description                text CHECK (char_length(description) <= 200),
  events                     text[] NOT NULL,
  secret                     text NOT NULL,
  previous_secret            text,
  previous_secret_expires_at timestamptz,
  active                     boolean NOT NULL DEFAULT true,
  disabled_reason            text,
  created_by                 uuid NOT NULL REFERENCES users (id),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhooks_events_valid CHECK (
    cardinality(events) > 0
    AND events <@ ARRAY['scan.flagged', 'report.created', 'report.updated', 'lot.recalled']
  )
);
CREATE INDEX webhooks_org_idx ON webhooks (org_id);

-- The outbox: one row per message and endpoint, written in the same transaction as the change
-- it reports. The body is stored as sent, so every retry carries (and signs) the same bytes.
CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id      uuid NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
  event_type      text NOT NULL,
  body            text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  response_status integer,
  duration_ms     integer,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_webhook_idx ON webhook_deliveries (webhook_id, created_at DESC);
`,
  },
  {
    id: '006_aggregation',
    sql: /* sql */ `
-- Packing units into cases and pallets, recorded as EPCIS aggregation (packed / unpacked) events.
ALTER TABLE events DROP CONSTRAINT events_type_check;
ALTER TABLE events ADD CONSTRAINT events_type_check CHECK (type IN (
  'commissioned', 'shipped', 'received', 'stored', 'inspected', 'sold', 'decommissioned', 'recalled', 'packed', 'unpacked'
));
-- Every event about a case carries its SSCC in payload.data.sscc: this finds a case's history.
CREATE INDEX events_sscc_idx ON events ((payload -> 'data' ->> 'sscc')) WHERE payload -> 'data' ? 'sscc';

-- The last SSCC serial reference an organisation issued (SSCCs are built from its GS1 Company Prefix).
ALTER TABLE organizations ADD COLUMN sscc_counter bigint NOT NULL DEFAULT 0 CHECK (sscc_counter >= 0);

-- A case or pallet, identified by its Serial Shipping Container Code (GS1 AI 00). It moves as one:
-- the units inside are shipped and received with it, and leave it only when it is unpacked.
CREATE TABLE containers (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sscc                     text NOT NULL UNIQUE CHECK (sscc ~ '^[0-9]{18}$'),
  kind                     text NOT NULL CHECK (kind IN ('case', 'pallet')),
  label                    text CHECK (char_length(label) <= 80),
  org_id                   uuid NOT NULL REFERENCES organizations (id),
  custodian_org_id         uuid NOT NULL REFERENCES organizations (id),
  pending_recipient_org_id uuid REFERENCES organizations (id),
  status                   text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'in_transit', 'unpacked')),
  created_by               uuid REFERENCES users (id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  unpacked_at              timestamptz
);
CREATE INDEX containers_custodian_idx ON containers (custodian_org_id, created_at DESC);
CREATE INDEX containers_org_idx ON containers (org_id, created_at DESC);
CREATE INDEX containers_pending_idx ON containers (pending_recipient_org_id) WHERE pending_recipient_org_id IS NOT NULL;

ALTER TABLE items ADD COLUMN container_id uuid REFERENCES containers (id);
CREATE INDEX items_container_idx ON items (container_id) WHERE container_id IS NOT NULL;
`,
  },
  {
    id: '007_signed_out_sessions',
    sql: /* sql */ `
-- Sessions ended by signing out. Every session token carries an id (jti); a token whose id is
-- listed here is refused, so signing out ends it on the server at once, not when it expires.
-- Rows are only needed until the token would have expired, and are cleared after that.
CREATE TABLE revoked_tokens (
  jti        uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX revoked_tokens_expires_idx ON revoked_tokens (expires_at);
`,
  },
  {
    id: '008_ledger_guards',
    sql: /* sql */ `
-- Only an event's anchor may still change, and only once: everything recorded is fixed, the
-- copies of signed fields (type, parties, count) included.
CREATE OR REPLACE FUNCTION forbid_event_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['anchor_id', 'merkle_index', 'merkle_proof'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['anchor_id', 'merkle_index', 'merkle_proof']) THEN
    RAISE EXCEPTION 'supply chain events are append-only';
  END IF;
  IF OLD.anchor_id IS NOT NULL
     AND (NEW.anchor_id IS DISTINCT FROM OLD.anchor_id
          OR NEW.merkle_index IS DISTINCT FROM OLD.merkle_index
          OR NEW.merkle_proof IS DISTINCT FROM OLD.merkle_proof) THEN
    RAISE EXCEPTION 'an anchored event cannot be moved to another anchor';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER event_items_no_update BEFORE UPDATE ON event_items FOR EACH ROW EXECUTE FUNCTION forbid_update();
CREATE TRIGGER anchors_no_update BEFORE UPDATE ON anchors FOR EACH ROW EXECUTE FUNCTION forbid_update();

-- TRUNCATE skips row triggers, so the tables that only ever grow need a guard of their own.
CREATE FUNCTION forbid_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% cannot be emptied', TG_TABLE_NAME;
END
$$;
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON events FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
CREATE TRIGGER event_items_no_truncate BEFORE TRUNCATE ON event_items FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
CREATE TRIGGER anchors_no_truncate BEFORE TRUNCATE ON anchors FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
CREATE TRIGGER reports_no_truncate BEFORE TRUNCATE ON reports FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
CREATE TRIGGER report_updates_no_truncate BEFORE TRUNCATE ON report_updates FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

-- Recalls still waiting to be published on-chain.
CREATE INDEX batches_unpublished_recalls_idx ON batches (recalled_at)
  WHERE status = 'recalled' AND recall_tx_hash IS NULL;
`,
  },
  {
    id: '009_shipments_returns_email',
    sql: /* sql */ `
-- Shipments taken back before they arrive, and sold units customers return.
ALTER TABLE events DROP CONSTRAINT events_type_check;
ALTER TABLE events ADD CONSTRAINT events_type_check CHECK (type IN (
  'commissioned', 'shipped', 'received', 'stored', 'inspected', 'sold', 'decommissioned', 'recalled', 'packed',
  'unpacked', 'shipment_cancelled', 'returned'
));
CREATE INDEX items_in_transit_idx ON items (custodian_org_id) WHERE status = 'in_transit';
CREATE INDEX scans_created_idx ON scans (created_at);

ALTER TABLE webhooks DROP CONSTRAINT webhooks_events_valid;
ALTER TABLE webhooks ADD CONSTRAINT webhooks_events_valid CHECK (
  cardinality(events) > 0
  AND events <@ ARRAY['scan.flagged', 'report.created', 'report.updated', 'lot.recalled', 'shipment.sent',
                      'shipment.received', 'shipment.cancelled']
);

-- Which platform events a person gets by email. Flagged scans are opt-in: there can be many.
ALTER TABLE users ADD COLUMN email_topics text[] NOT NULL DEFAULT ARRAY['recalls', 'shipments', 'reports'];
ALTER TABLE users ADD CONSTRAINT users_email_topics_valid CHECK (
  email_topics <@ ARRAY['recalls', 'shipments', 'reports', 'flagged_scans']
);

-- Outbox for email, sent by a background loop. The text is removed once a message is finished.
CREATE TABLE emails (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_address      text NOT NULL,
  topic           text NOT NULL,
  -- Messages with the same key are not repeated to the same person within a quiet period.
  quiet_key       text,
  subject         text NOT NULL,
  body            jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX emails_due_idx ON emails (next_attempt_at) WHERE status = 'pending';
CREATE INDEX emails_quiet_idx ON emails (user_id, quiet_key, created_at DESC) WHERE quiet_key IS NOT NULL;

-- EPCIS events captured from partners' systems, by their own event id: sending one twice is safe.
CREATE TABLE epcis_captures (
  org_id      uuid NOT NULL REFERENCES organizations (id),
  epcis_id    text NOT NULL CHECK (char_length(epcis_id) <= 500),
  event_ids   uuid[] NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, epcis_id)
);
`,
  },
  {
    id: '010_product_passport',
    sql: /* sql */ `
-- Repair shops, service centres and recyclers: partners that work on units after sale.
ALTER TABLE organizations DROP CONSTRAINT organizations_type_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_type_check CHECK (type IN (
  'platform', 'manufacturer', 'distributor', 'logistics', 'retailer', 'regulator', 'service'
));

-- Life after sale: consumer ownership (recorded by the platform's registry), repairs and recycling.
ALTER TABLE events DROP CONSTRAINT events_type_check;
ALTER TABLE events ADD CONSTRAINT events_type_check CHECK (type IN (
  'commissioned', 'shipped', 'received', 'stored', 'inspected', 'sold', 'decommissioned', 'recalled', 'packed',
  'unpacked', 'shipment_cancelled', 'returned', 'owner_registered', 'ownership_transferred', 'repaired', 'recycled'
));

-- The structured Digital Product Passport: materials, substances of concern, packaging, repair, recycling.
ALTER TABLE products ADD COLUMN passport jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(passport) = 'object');

-- What a recall asks of people, and how urgent it is.
ALTER TABLE batches
  ADD COLUMN recall_severity   text CHECK (recall_severity IN ('high', 'medium', 'low')),
  ADD COLUMN recall_action     text CHECK (char_length(recall_action) <= 500),
  ADD COLUMN recall_notice_url text CHECK (char_length(recall_notice_url) <= 500);
CREATE INDEX batches_recalled_idx ON batches (recalled_at DESC) WHERE status = 'recalled';

-- Registered consumer owners of a unit, one after the other. An owner is known only by a random
-- owner key kept on their phone (stored here as a keyed hash) and the anonymous device it was
-- registered on: never by name. A transfer code (also hashed) hands the unit to the next owner.
CREATE TABLE ownerships (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id             uuid NOT NULL REFERENCES items (id),
  owner_no            integer NOT NULL CHECK (owner_no > 0),
  token_hash          text NOT NULL UNIQUE,
  device_hash         text NOT NULL,
  started_at          timestamptz NOT NULL DEFAULT now(),
  ended_at            timestamptz,
  end_reason          text CHECK (end_reason IN ('transferred', 'returned', 'recycled')),
  stolen_at           timestamptz,
  transfer_code_hash  text,
  transfer_expires_at timestamptz,
  transfer_failures   integer NOT NULL DEFAULT 0 CHECK (transfer_failures >= 0),
  UNIQUE (item_id, owner_no),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX ownerships_current_idx ON ownerships (item_id) WHERE ended_at IS NULL;
CREATE INDEX ownerships_device_idx ON ownerships (item_id, device_hash);
CREATE TRIGGER ownerships_no_delete BEFORE DELETE ON ownerships FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Secure NFC tags (NTAG 424 DNA) paired with units. Their keys are derived from the platform key,
-- never stored. read_counter is the highest tap counter accepted: a lower or equal one is a replay.
CREATE TABLE nfc_tags (
  item_id              uuid PRIMARY KEY REFERENCES items (id),
  uid                  text NOT NULL UNIQUE CHECK (uid ~ '^[0-9A-F]{14}$'),
  read_counter         integer NOT NULL DEFAULT -1 CHECK (read_counter >= -1),
  last_tap_at          timestamptz,
  last_tap_device_hash text,
  paired_by            uuid REFERENCES users (id),
  paired_at            timestamptz NOT NULL DEFAULT now()
);

-- Public warnings about a product: counterfeits found in the market, safety information.
-- Published by its manufacturer or a regulator, shown on every scan and on the public alerts page.
CREATE TABLE product_notices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL REFERENCES products (id),
  org_id       uuid NOT NULL REFERENCES organizations (id),
  kind         text NOT NULL CHECK (kind IN ('counterfeit_warning', 'safety_notice')),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 10 AND 2000),
  url          text CHECK (char_length(url) <= 500),
  created_by   uuid NOT NULL REFERENCES users (id),
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  withdrawn_by uuid REFERENCES users (id)
);
CREATE INDEX product_notices_product_idx ON product_notices (product_id, published_at DESC);
CREATE INDEX product_notices_active_idx ON product_notices (published_at DESC) WHERE withdrawn_at IS NULL;
CREATE TRIGGER product_notices_no_delete BEFORE DELETE ON product_notices
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
`,
  },
];
