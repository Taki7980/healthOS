-- At most one live request per search: the database, not the app, stops two concurrent "1" replies from creating two reservations.
-- An expired row stays PENDING until the 30 s sweeper marks it EXPIRED, so a new pick can be refused for up to that long.
CREATE UNIQUE INDEX IF NOT EXISTS reservations_one_pending_per_search ON reservations (search_id) WHERE status = 'PENDING';

-- done = false while a delivery is being handled (a claim). A failed or crashed attempt can be reclaimed after a short lease.
ALTER TABLE processed_messages ADD COLUMN IF NOT EXISTS done boolean NOT NULL DEFAULT true;

ALTER TABLE medicines ADD COLUMN IF NOT EXISTS requires_prescription boolean NOT NULL DEFAULT false;
