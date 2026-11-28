-- The 30 s sweeper and the prune job filter on these columns; without indexes each run scans the whole table.
CREATE INDEX IF NOT EXISTS processed_messages_processed_at_idx ON processed_messages (processed_at);
CREATE INDEX IF NOT EXISTS customer_sessions_last_seen_idx ON customer_sessions (last_seen);
CREATE INDEX IF NOT EXISTS reservations_pending_expires_at_idx ON reservations (expires_at) WHERE status = 'PENDING';
