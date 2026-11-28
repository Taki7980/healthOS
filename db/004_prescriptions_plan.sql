-- Tier: 'pro' pharmacies get the REPORT command (leads + unmet nearby demand).
ALTER TABLE pharmacies ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'basic' CHECK (plan IN ('basic', 'pro'));

-- One-time prescription links. Only the SHA-256 of the token is stored, and never the image: it is fetched from WhatsApp at view time.
-- Rows are deleted by the prune job once expired.
CREATE TABLE IF NOT EXISTS prescription_links (
  token_hash text PRIMARY KEY,
  reservation_id text NOT NULL REFERENCES reservations (id),
  media_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  viewed_at timestamptz
);
CREATE INDEX IF NOT EXISTS prescription_links_expires_at_idx ON prescription_links (expires_at);
CREATE INDEX IF NOT EXISTS searches_created_at_idx ON searches (created_at);
