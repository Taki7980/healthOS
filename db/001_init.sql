-- Plain PostgreSQL. Geo filtering is done in the app (bounding box in SQL, haversine in JS).
CREATE TABLE IF NOT EXISTS pharmacies (
  id text PRIMARY KEY,
  name text NOT NULL,
  phone_number text NOT NULL UNIQUE,
  address text,
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  active boolean NOT NULL DEFAULT true,
  search_radius_km double precision NOT NULL,
  subscription_active_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pharmacies_latitude_longitude_idx ON pharmacies (latitude, longitude);

CREATE TABLE IF NOT EXISTS medicines (
  id text PRIMARY KEY,
  brand_name text NOT NULL,
  generic_name text,
  strength text,
  normalized_name text NOT NULL UNIQUE,
  aliases text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS pharmacy_inventory (
  pharmacy_id text NOT NULL REFERENCES pharmacies (id),
  medicine_id text NOT NULL REFERENCES medicines (id),
  status text NOT NULL CHECK (status IN ('IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN')),
  quantity integer,
  last_confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (pharmacy_id, medicine_id)
);

CREATE TABLE IF NOT EXISTS searches (
  id text PRIMARY KEY,
  customer_id text NOT NULL,
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  items jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL CHECK (status IN ('RECEIVED', 'SEARCHING', 'RESULTS_AVAILABLE', 'EXPIRED', 'CANCELLED')),
  result_pharmacy_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL
);

-- No ON DELETE CASCADE: deleting a search that has reservations fails instead of silently dropping leads.
CREATE TABLE IF NOT EXISTS reservations (
  id text PRIMARY KEY,
  search_id text NOT NULL REFERENCES searches (id),
  customer_id text NOT NULL,
  pharmacy_id text NOT NULL REFERENCES pharmacies (id),
  status text NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'EXPIRED', 'CANCELLED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS reservations_pharmacy_id_status_idx ON reservations (pharmacy_id, status);
CREATE INDEX IF NOT EXISTS reservations_search_id_status_idx ON reservations (search_id, status);

CREATE TABLE IF NOT EXISTS customer_sessions (
  customer_id text PRIMARY KEY,
  data jsonb NOT NULL,
  last_seen timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_messages (
  message_id text PRIMARY KEY,
  processed_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY,
  actor_type text NOT NULL,
  actor_id text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
