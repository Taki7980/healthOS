import type { Availability, CustomerSession, Inventory, Medicine, Pharmacy, Plan, PrescriptionLink, Reservation, ReservationStatus, Search, SearchItem } from '../../modules/core/domain.js';
import { distanceKm } from '../../modules/core/domain.js';
import { MESSAGE_LEASE_MS, type ClaimResult, type Overview, type Repository } from '../../modules/core/repository.js';
import type { Queryable } from './queryable.js';

const SESSION_TTL_MS = 24 * 3_600_000;
const PROCESSED_MESSAGE_TTL_MS = 6 * 3_600_000;

type PharmacyRow = { id: string; name: string; phone_number: string; address: string | null; latitude: number; longitude: number; active: boolean; search_radius_km: number; subscription_active_until: Date | null; plan: Plan };
type PrescriptionLinkRow = { token_hash: string; reservation_id: string; media_id: string; expires_at: Date; viewed_at: Date | null };
type MedicineRow = { id: string; brand_name: string; generic_name: string | null; strength: string | null; normalized_name: string; aliases: string[]; active: boolean; requires_prescription: boolean };
type InventoryRow = { pharmacy_id: string; medicine_id: string; status: Availability; quantity: number | null; last_confirmed_at: Date };
type SearchRow = { id: string; customer_id: string; latitude: number; longitude: number; items: SearchItem[]; status: Search['status']; result_pharmacy_ids: string[]; created_at: Date };
type ReservationRow = { id: string; search_id: string; customer_id: string; pharmacy_id: string; status: ReservationStatus; expires_at: Date; created_at: Date };
type SessionRow = { data: CustomerSession; last_seen: Date };

// Writes bind epoch ms through to_timestamp(ms / 1000); reads come back as Date and convert with getTime().
const TS = (placeholder: string) => `to_timestamp(${placeholder}::float8 / 1000)`;
const nul = <T>(value: T | undefined) => value ?? null;

const toPharmacy = (r: PharmacyRow): Pharmacy => ({
  id: r.id, name: r.name, phoneNumber: r.phone_number, address: r.address ?? undefined, latitude: r.latitude, longitude: r.longitude,
  active: r.active, searchRadiusKm: r.search_radius_km, subscriptionActiveUntil: r.subscription_active_until?.getTime(), plan: r.plan,
});
const toMedicine = (r: MedicineRow): Medicine => ({
  id: r.id, brandName: r.brand_name, genericName: r.generic_name ?? undefined, strength: r.strength ?? undefined,
  normalizedName: r.normalized_name, aliases: r.aliases, active: r.active, requiresPrescription: r.requires_prescription,
});
const toInventory = (r: InventoryRow): Inventory => ({
  pharmacyId: r.pharmacy_id, medicineId: r.medicine_id, status: r.status, quantity: r.quantity ?? undefined, lastConfirmedAt: r.last_confirmed_at.getTime(),
});
const toSearch = (r: SearchRow): Search => ({
  id: r.id, customerId: r.customer_id, latitude: r.latitude, longitude: r.longitude, items: r.items, status: r.status,
  createdAt: r.created_at.getTime(), resultPharmacyIds: r.result_pharmacy_ids,
});
const toReservation = (r: ReservationRow): Reservation => ({
  id: r.id, searchId: r.search_id, customerId: r.customer_id, pharmacyId: r.pharmacy_id, status: r.status,
  expiresAt: r.expires_at.getTime(), createdAt: r.created_at.getTime(),
});

// Column names come only from this constant, never from input.
const PHARMACY_PATCH_COLUMNS = [
  ['name', 'name'], ['phoneNumber', 'phone_number'], ['address', 'address'], ['latitude', 'latitude'], ['longitude', 'longitude'],
  ['active', 'active'], ['searchRadiusKm', 'search_radius_km'], ['subscriptionActiveUntil', 'subscription_active_until'], ['plan', 'plan'],
] as const;

export class PostgresRepository implements Repository {
  constructor(private db: Queryable) {}

  async listPharmacies(): Promise<Pharmacy[]> {
    return (await this.db.query<PharmacyRow>('SELECT * FROM pharmacies ORDER BY id')).rows.map(toPharmacy);
  }

  async getPharmacy(id: string): Promise<Pharmacy | undefined> {
    const { rows } = await this.db.query<PharmacyRow>('SELECT * FROM pharmacies WHERE id = $1', [id]);
    return rows[0] && toPharmacy(rows[0]);
  }

  async findPharmacyByPhone(phoneNumber: string): Promise<Pharmacy | undefined> {
    const { rows } = await this.db.query<PharmacyRow>('SELECT * FROM pharmacies WHERE phone_number = $1', [phoneNumber]);
    return rows[0] && toPharmacy(rows[0]);
  }

  async findSearchablePharmaciesNear(latitude: number, longitude: number, radiusKm: number, now: number): Promise<Pharmacy[]> {
    // shortcut: no antimeridian wrap in the bounding box, fine for the current service area; upgrade if a search can sit within radiusKm of +/-180 degrees.
    const latDelta = radiusKm / 111;
    const lngDelta = Math.min(180, radiusKm / (111 * Math.cos(latitude * Math.PI / 180)));
    const { rows } = await this.db.query<PharmacyRow>(
      `SELECT * FROM pharmacies
       WHERE active AND subscription_active_until > ${TS('$1')}
         AND latitude BETWEEN $2 AND $3 AND longitude BETWEEN $4 AND $5`,
      [now, latitude - latDelta, latitude + latDelta, longitude - lngDelta, longitude + lngDelta],
    );
    // A pharmacy's own search radius caps how far it is searchable, matching MemoryRepository.
    return rows.map(toPharmacy)
      .filter(p => distanceKm(latitude, longitude, p.latitude, p.longitude) <= Math.min(radiusKm, p.searchRadiusKm));
  }

  async createPharmacy(p: Pharmacy): Promise<void> {
    await this.db.query(
      `INSERT INTO pharmacies (id, name, phone_number, address, latitude, longitude, active, search_radius_km, subscription_active_until, plan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${TS('$9')}, $10)`,
      [p.id, p.name, p.phoneNumber, nul(p.address), p.latitude, p.longitude, p.active, p.searchRadiusKm, nul(p.subscriptionActiveUntil), p.plan],
    );
  }

  async updatePharmacy(id: string, patch: Partial<Omit<Pharmacy, 'id'>>): Promise<Pharmacy | undefined> {
    // undefined means "not in patch", so an optional field cannot be cleared back to undefined here.
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [key, column] of PHARMACY_PATCH_COLUMNS) {
      const value = patch[key];
      if (value === undefined) continue;
      params.push(value);
      const placeholder = `$${params.length}`;
      sets.push(`${column} = ${key === 'subscriptionActiveUntil' ? TS(placeholder) : placeholder}`);
    }
    if (sets.length === 0) return this.getPharmacy(id);
    const { rows } = await this.db.query<PharmacyRow>(`UPDATE pharmacies SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    return rows[0] && toPharmacy(rows[0]);
  }

  async listMedicines(): Promise<Medicine[]> {
    return (await this.db.query<MedicineRow>('SELECT * FROM medicines ORDER BY id')).rows.map(toMedicine);
  }

  async createMedicine(m: Medicine): Promise<void> {
    await this.db.query(
      'INSERT INTO medicines (id, brand_name, generic_name, strength, normalized_name, aliases, active, requires_prescription) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [m.id, m.brandName, nul(m.genericName), nul(m.strength), m.normalizedName, m.aliases, m.active, m.requiresPrescription],
    );
  }

  async listInventory(pharmacyId: string): Promise<Inventory[]> {
    const { rows } = await this.db.query<InventoryRow>('SELECT * FROM pharmacy_inventory WHERE pharmacy_id = $1', [pharmacyId]);
    return rows.map(toInventory);
  }

  async findInventory(pharmacyIds: string[], medicineIds: string[]): Promise<Inventory[]> {
    const { rows } = await this.db.query<InventoryRow>(
      'SELECT * FROM pharmacy_inventory WHERE pharmacy_id = ANY($1::text[]) AND medicine_id = ANY($2::text[])',
      [pharmacyIds, medicineIds],
    );
    return rows.map(toInventory);
  }

  async upsertInventory(row: { pharmacyId: string; medicineId: string; status: Availability; quantity?: number; lastConfirmedAt: number }): Promise<Inventory> {
    const { rows } = await this.db.query<InventoryRow>(
      `INSERT INTO pharmacy_inventory (pharmacy_id, medicine_id, status, quantity, last_confirmed_at)
       VALUES ($1, $2, $3, $4, ${TS('$5')})
       ON CONFLICT (pharmacy_id, medicine_id) DO UPDATE SET
         status = EXCLUDED.status, quantity = EXCLUDED.quantity, last_confirmed_at = EXCLUDED.last_confirmed_at
       RETURNING *`,
      [row.pharmacyId, row.medicineId, row.status, nul(row.quantity), row.lastConfirmedAt],
    );
    return toInventory(rows[0]);
  }

  async createSearch(s: Search): Promise<void> {
    await this.db.query(
      `INSERT INTO searches (id, customer_id, latitude, longitude, items, status, result_pharmacy_ids, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::text[], ${TS('$8')})`,
      [s.id, s.customerId, s.latitude, s.longitude, JSON.stringify(s.items), s.status, s.resultPharmacyIds, s.createdAt],
    );
  }

  async getSearch(id: string): Promise<Search | undefined> {
    const { rows } = await this.db.query<SearchRow>('SELECT * FROM searches WHERE id = $1', [id]);
    return rows[0] && toSearch(rows[0]);
  }

  async deleteSearch(id: string): Promise<void> {
    await this.db.query('DELETE FROM searches WHERE id = $1', [id]);
  }

  async createReservation(r: Reservation): Promise<boolean> {
    // No conflict target: covers both the primary key and reservations_one_pending_per_search.
    const { rows } = await this.db.query(
      `INSERT INTO reservations (id, search_id, customer_id, pharmacy_id, status, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, ${TS('$6')}, ${TS('$7')})
       ON CONFLICT DO NOTHING RETURNING id`,
      [r.id, r.searchId, r.customerId, r.pharmacyId, r.status, r.expiresAt, r.createdAt],
    );
    return rows.length === 1;
  }

  async getReservation(id: string): Promise<Reservation | undefined> {
    const { rows } = await this.db.query<ReservationRow>('SELECT * FROM reservations WHERE id = $1', [id]);
    return rows[0] && toReservation(rows[0]);
  }

  async findPendingReservationForSearch(searchId: string, now: number): Promise<Reservation | undefined> {
    const { rows } = await this.db.query<ReservationRow>(
      `SELECT * FROM reservations WHERE search_id = $1 AND status = 'PENDING' AND expires_at > ${TS('$2')}
       ORDER BY created_at DESC LIMIT 1`,
      [searchId, now],
    );
    return rows[0] && toReservation(rows[0]);
  }

  async findLatestPendingReservationForPharmacy(pharmacyId: string, now: number): Promise<Reservation | undefined> {
    const { rows } = await this.db.query<ReservationRow>(
      `SELECT * FROM reservations WHERE pharmacy_id = $1 AND status = 'PENDING' AND expires_at > ${TS('$2')}
       ORDER BY created_at DESC LIMIT 1`,
      [pharmacyId, now],
    );
    return rows[0] && toReservation(rows[0]);
  }

  async findConfirmedReservationForSearch(searchId: string): Promise<Reservation | undefined> {
    const { rows } = await this.db.query<ReservationRow>(
      `SELECT * FROM reservations WHERE search_id = $1 AND status = 'CONFIRMED' ORDER BY created_at DESC LIMIT 1`, [searchId]);
    return rows[0] && toReservation(rows[0]);
  }

  async createPrescriptionLink(link: PrescriptionLink): Promise<void> {
    await this.db.query(
      `INSERT INTO prescription_links (token_hash, reservation_id, media_id, expires_at, viewed_at) VALUES ($1, $2, $3, ${TS('$4')}, ${TS('$5')})`,
      [link.tokenHash, link.reservationId, link.mediaId, link.expiresAt, nul(link.viewedAt)],
    );
  }

  async getPrescriptionLink(tokenHash: string, now: number): Promise<PrescriptionLink | undefined> {
    const { rows } = await this.db.query<PrescriptionLinkRow>(
      `SELECT * FROM prescription_links WHERE token_hash = $1 AND viewed_at IS NULL AND expires_at > ${TS('$2')}`, [tokenHash, now]);
    const r = rows[0];
    return r && { tokenHash: r.token_hash, reservationId: r.reservation_id, mediaId: r.media_id, expiresAt: r.expires_at.getTime() };
  }

  async consumePrescriptionLink(tokenHash: string, now: number): Promise<boolean> {
    const { rows } = await this.db.query<{ token_hash: string }>(
      `UPDATE prescription_links SET viewed_at = ${TS('$2')} WHERE token_hash = $1 AND viewed_at IS NULL AND expires_at > ${TS('$2')} RETURNING token_hash`,
      [tokenHash, now],
    );
    return rows.length === 1;
  }

  async transitionReservation(id: string, from: ReservationStatus, to: ReservationStatus, aliveAt?: number): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE reservations SET status = $3 WHERE id = $1 AND status = $2 AND ($4::float8 IS NULL OR expires_at > ${TS('$4')}) RETURNING id`,
      [id, from, to, nul(aliveAt)],
    );
    return rows.length === 1;
  }

  async expireReservations(now: number): Promise<Reservation[]> {
    const { rows } = await this.db.query<ReservationRow>(
      `UPDATE reservations SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= ${TS('$1')} RETURNING *`,
      [now],
    );
    return rows.map(toReservation);
  }

  async getSession(customerId: string): Promise<CustomerSession | undefined> {
    const { rows } = await this.db.query<SessionRow>('SELECT data, last_seen FROM customer_sessions WHERE customer_id = $1', [customerId]);
    // lastSeen comes from the column, the one pruneEphemeral reads.
    return rows[0] && { ...rows[0].data, lastSeen: rows[0].last_seen.getTime() };
  }

  async saveSession(customerId: string, session: CustomerSession): Promise<void> {
    await this.db.query(
      `INSERT INTO customer_sessions (customer_id, data, last_seen) VALUES ($1, $2::jsonb, ${TS('$3')})
       ON CONFLICT (customer_id) DO UPDATE SET data = EXCLUDED.data, last_seen = EXCLUDED.last_seen`,
      [customerId, JSON.stringify(session), session.lastSeen],
    );
  }

  async claimMessage(messageId: string, now: number): Promise<ClaimResult> {
    // Insert wins for a new id; an existing row is retaken only while unfinished and past the lease. Row lock makes it single-winner.
    const { rows } = await this.db.query(
      `INSERT INTO processed_messages (message_id, processed_at, done) VALUES ($1, ${TS('$2')}, false)
       ON CONFLICT (message_id) DO UPDATE SET processed_at = EXCLUDED.processed_at
       WHERE NOT processed_messages.done AND processed_messages.processed_at <= ${TS('$3')}
       RETURNING message_id`,
      [messageId, now, now - MESSAGE_LEASE_MS],
    );
    if (rows.length === 1) return 'claimed';
    // Lost the claim: a row released in between reads as busy, so the provider retries instead of the message being acknowledged.
    const existing = await this.db.query<{ done: boolean }>('SELECT done FROM processed_messages WHERE message_id = $1', [messageId]);
    return existing.rows[0]?.done ? 'done' : 'busy';
  }

  async markMessageProcessed(messageId: string, now: number): Promise<void> {
    await this.db.query(
      `INSERT INTO processed_messages (message_id, processed_at, done) VALUES ($1, ${TS('$2')}, true)
       ON CONFLICT (message_id) DO UPDATE SET done = true, processed_at = EXCLUDED.processed_at`,
      [messageId, now],
    );
  }

  async releaseMessage(messageId: string): Promise<void> {
    await this.db.query('DELETE FROM processed_messages WHERE message_id = $1 AND NOT done', [messageId]);
  }

  async pruneEphemeral(now: number): Promise<void> {
    await this.db.query(`DELETE FROM processed_messages WHERE processed_at < ${TS('$1')}`, [now - PROCESSED_MESSAGE_TTL_MS]);
    await this.db.query(`DELETE FROM customer_sessions WHERE last_seen < ${TS('$1')}`, [now - SESSION_TTL_MS]);
    await this.db.query(`DELETE FROM prescription_links WHERE expires_at <= ${TS('$1')}`, [now]);
  }

  async overview(): Promise<Overview> {
    const { rows } = await this.db.query<{ searches: number; unique_customers: number; successful_searches: number; reservations: number; completed_reservations: number }>(
      `SELECT
         (SELECT count(*)::int FROM searches) AS searches,
         (SELECT count(DISTINCT customer_id)::int FROM searches) AS unique_customers,
         (SELECT count(*)::int FROM searches WHERE status = 'RESULTS_AVAILABLE') AS successful_searches,
         (SELECT count(*)::int FROM reservations) AS reservations,
         (SELECT count(*)::int FROM reservations WHERE status = 'CONFIRMED') AS completed_reservations`,
    );
    const r = rows[0];
    return {
      searches: r.searches,
      uniqueCustomers: r.unique_customers,
      successfulSearches: r.successful_searches,
      successRate: r.searches === 0 ? 0 : r.successful_searches / r.searches,
      reservations: r.reservations,
      completedReservations: r.completed_reservations,
    };
  }

  async pharmacyLeads(since: number, until?: number): Promise<{ pharmacyId: string; name: string; reservations: number; confirmed: number }[]> {
    // Only pharmacies with at least one reservation since `since` (created_at >= since) appear.
    const { rows } = await this.db.query<{ pharmacy_id: string; name: string; reservations: number; confirmed: number }>(
      `SELECT p.id AS pharmacy_id, p.name, count(*)::int AS reservations,
              count(DISTINCT r.search_id) FILTER (WHERE r.status = 'CONFIRMED')::int AS confirmed
       FROM reservations r JOIN pharmacies p ON p.id = r.pharmacy_id
       WHERE r.created_at >= ${TS('$1')} AND ($2::float8 IS NULL OR r.created_at < ${TS('$2')})
       GROUP BY p.id, p.name ORDER BY p.id`,
      [since, until ?? null],
    );
    return rows.map(r => ({ pharmacyId: r.pharmacy_id, name: r.name, reservations: r.reservations, confirmed: r.confirmed }));
  }

  async demandNear(pharmacyId: string, since: number, limit: number): Promise<{ medicineId: string; brandName: string; customers: number }[]> {
    // Haversine in SQL, same formula as distanceKm, so both stores agree at the radius edge.
    const { rows } = await this.db.query<{ medicine_id: string; brand_name: string; customers: number }>(
      `SELECT m.id AS medicine_id, m.brand_name, count(DISTINCT s.customer_id)::int AS customers
       FROM pharmacies p
       JOIN searches s ON s.created_at >= ${TS('$2')}
       CROSS JOIN LATERAL jsonb_array_elements(s.items) AS item
       JOIN medicines m ON m.id = item->>'medicineId'
       WHERE p.id = $1
         AND 2 * 6371 * asin(sqrt(power(sin(radians(s.latitude - p.latitude) / 2), 2)
             + cos(radians(p.latitude)) * cos(radians(s.latitude)) * power(sin(radians(s.longitude - p.longitude) / 2), 2))) <= p.search_radius_km
         AND NOT EXISTS (SELECT 1 FROM pharmacy_inventory i WHERE i.pharmacy_id = p.id AND i.medicine_id = m.id AND i.status = 'IN_STOCK')
       GROUP BY m.id, m.brand_name
       ORDER BY customers DESC, m.brand_name
       LIMIT $3`,
      [pharmacyId, since, limit],
    );
    return rows.map(r => ({ medicineId: r.medicine_id, brandName: r.brand_name, customers: r.customers }));
  }
}
