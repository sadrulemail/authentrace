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
];
