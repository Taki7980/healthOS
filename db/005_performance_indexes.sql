-- Analytics and geo query indexes: avoid full table scans on reservations leads/reports and inactive pharmacies.
CREATE INDEX IF NOT EXISTS reservations_created_at_idx ON reservations (created_at);
CREATE INDEX IF NOT EXISTS reservations_pharmacy_id_created_at_idx ON reservations (pharmacy_id, created_at);
CREATE INDEX IF NOT EXISTS pharmacies_active_lat_lon_idx ON pharmacies (latitude, longitude) WHERE active;
