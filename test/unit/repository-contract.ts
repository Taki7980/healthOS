import { beforeEach, describe, expect, it } from 'vitest';
import type { Pharmacy, Medicine, Search, Reservation, CustomerSession } from '../../src/modules/core/domain.js';
import { MESSAGE_LEASE_MS, type Repository } from '../../src/modules/core/repository.js';

// Behavioural contract every Repository implementation must pass. Each test gets a fresh repo from makeRepo.
const NOW = 1_700_000_000_123;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Away from the seeded Kolkata demo pharmacies, so the seed never leaks into search assertions.
const CENTRE = { latitude: 10, longitude: 10 };

const pharmacy = (id: string, over: Partial<Pharmacy> = {}): Pharmacy => ({
  id, name: `Pharmacy ${id}`, phoneNumber: `+9100000${id}`, latitude: CENTRE.latitude, longitude: CENTRE.longitude,
  active: true, searchRadiusKm: 2, subscriptionActiveUntil: NOW + 30 * DAY, plan: 'basic', ...over,
});
const medicine = (id: string, over: Partial<Medicine> = {}): Medicine => ({
  id, brandName: `Brand ${id}`, normalizedName: `norm${id}`, aliases: [], active: true, requiresPrescription: false, ...over,
});
const search = (id: string, over: Partial<Search> = {}): Search => ({
  id, customerId: 'wa:+919800000001', latitude: CENTRE.latitude, longitude: CENTRE.longitude,
  items: [{ rawInput: 'telma' }, { rawInput: 'ecosprin', medicineId: 'm2' }], status: 'RESULTS_AVAILABLE',
  createdAt: NOW - HOUR, resultPharmacyIds: ['ph1'], ...over,
});
const reservation = (id: string, over: Partial<Reservation> = {}): Reservation => ({
  id, searchId: 's1', customerId: 'wa:+919800000001', pharmacyId: 'ph1', status: 'PENDING',
  expiresAt: NOW + HOUR, createdAt: NOW - 1000, ...over,
});
// Parent rows that reservations reference (foreign keys).
const seedParents = async (repo: Repository) => {
  await repo.createPharmacy(pharmacy('ph1'));
  await repo.createSearch(search('s1'));
};
// One PENDING reservation per search is a DB rule, so each extra PENDING row needs its own search.
const ownSearch = async (repo: Repository, id: string) => {
  await repo.createSearch(search(id));
  return { searchId: id };
};
const noNulls = (value: object) => Object.values(value).every(v => v !== null);

export const repositoryContract = (name: string, makeRepo: () => Promise<Repository>) => describe(`${name} repository contract`, () => {
  let repo: Repository;
  beforeEach(async () => {
    repo = await makeRepo();
  }, 30_000);

  describe('pharmacies', () => {
    it('round-trips a pharmacy and finds it by phone', async () => {
      const p = pharmacy('ph1', { address: '1 Main Rd', subscriptionActiveUntil: NOW + 5 * DAY });
      await repo.createPharmacy(p);
      expect(await repo.getPharmacy('ph1')).toEqual(p);
      expect(await repo.findPharmacyByPhone(p.phoneNumber)).toEqual(p);
      expect((await repo.listPharmacies()).map(x => x.id)).toContain('ph1');
    });

    it('returns undefined for unknown ids and phones', async () => {
      expect(await repo.getPharmacy('nope')).toBeUndefined();
      expect(await repo.findPharmacyByPhone('+910000000000')).toBeUndefined();
    });

    it('omits absent optional fields instead of returning null', async () => {
      await repo.createPharmacy(pharmacy('ph1', { address: undefined, subscriptionActiveUntil: undefined }));
      const p = await repo.getPharmacy('ph1');
      expect(p).toBeDefined();
      expect(p?.address).toBeUndefined();
      expect(p?.subscriptionActiveUntil).toBeUndefined();
      expect(noNulls(p ?? {})).toBe(true);
    });

    it('updates only the patched fields and returns the new row', async () => {
      await repo.createPharmacy(pharmacy('ph1', { name: 'Old' }));
      const updated = await repo.updatePharmacy('ph1', { name: 'New', active: false, subscriptionActiveUntil: NOW + 7 * DAY });
      expect(updated).toEqual({ ...pharmacy('ph1', { name: 'Old' }), name: 'New', active: false, subscriptionActiveUntil: NOW + 7 * DAY });
      expect(await repo.getPharmacy('ph1')).toEqual(updated);
    });

    it('returns undefined when updating an unknown pharmacy', async () => {
      expect(await repo.updatePharmacy('nope', { name: 'X' })).toBeUndefined();
    });

    it('finds only active, subscribed pharmacies inside the radius', async () => {
      const near = pharmacy('near');
      // ~1.8 km north and ~1.8 km east: inside the bounding box, outside a 2 km circle (about 2.5 km).
      const corner = pharmacy('corner', { latitude: CENTRE.latitude + 0.9 * 2 / 111, longitude: CENTRE.longitude + 0.9 * 2 / (111 * Math.cos(CENTRE.latitude * Math.PI / 180)) });
      const far = pharmacy('far', { latitude: CENTRE.latitude + 0.1 });
      const small = pharmacy('small', { searchRadiusKm: 0.5, latitude: CENTRE.latitude + 0.009 });
      const inactive = pharmacy('inactive', { active: false });
      const lapsed = pharmacy('lapsed', { subscriptionActiveUntil: NOW });
      const unsubscribed = pharmacy('unsub', { subscriptionActiveUntil: undefined });
      for (const p of [near, corner, far, small, inactive, lapsed, unsubscribed]) await repo.createPharmacy(p);

      const found = await repo.findSearchablePharmaciesNear(CENTRE.latitude, CENTRE.longitude, 2, NOW);
      expect(found.map(p => p.id)).toEqual(['near']);
      expect(found[0]).toEqual(near);
    });
  });

  describe('medicines and inventory', () => {
    it('round-trips a medicine and omits absent optional fields', async () => {
      await repo.createMedicine(medicine('cm1', { genericName: 'Telmisartan', strength: '40 mg', aliases: ['Telmi'], requiresPrescription: true }));
      await repo.createMedicine(medicine('cm2'));
      const list = await repo.listMedicines();
      expect(list.find(m => m.id === 'cm1')).toEqual(medicine('cm1', { genericName: 'Telmisartan', strength: '40 mg', aliases: ['Telmi'], requiresPrescription: true }));
      const bare = list.find(m => m.id === 'cm2');
      expect(bare?.genericName).toBeUndefined();
      expect(bare?.strength).toBeUndefined();
      expect(noNulls(bare ?? {})).toBe(true);
      expect(await repo.getMedicine('cm1')).toEqual(list.find(m => m.id === 'cm1'));
      expect(await repo.getMedicine('nope')).toBeUndefined();
      expect(await repo.getMedicineByNormalizedName('normcm1')).toEqual(list.find(m => m.id === 'cm1'));
      expect(await repo.getMedicineByNormalizedName('nope')).toBeUndefined();
      expect(await repo.hasPrescriptionRequired(['cm1', 'cm2'])).toBe(true);
      expect(await repo.hasPrescriptionRequired(['cm2'])).toBe(false);
      expect(await repo.hasPrescriptionRequired([])).toBe(false);
    });

    it('upserts inventory in batches and keeps the last row for duplicate keys', async () => {
      await repo.createPharmacy(pharmacy('ph1'));
      await repo.createMedicine(medicine('cm1'));
      await repo.createMedicine(medicine('cm2'));
      await repo.upsertInventoryBatch([
        { pharmacyId: 'ph1', medicineId: 'cm1', status: 'IN_STOCK', quantity: 5, lastConfirmedAt: NOW },
        { pharmacyId: 'ph1', medicineId: 'cm2', status: 'OUT_OF_STOCK', lastConfirmedAt: NOW },
        { pharmacyId: 'ph1', medicineId: 'cm1', status: 'IN_STOCK', quantity: 12, lastConfirmedAt: NOW + HOUR },
      ]);
      const rows = (await repo.listInventory('ph1')).sort((a, b) => a.medicineId.localeCompare(b.medicineId));
      expect(rows).toEqual([
        { pharmacyId: 'ph1', medicineId: 'cm1', status: 'IN_STOCK', quantity: 12, lastConfirmedAt: NOW + HOUR },
        { pharmacyId: 'ph1', medicineId: 'cm2', status: 'OUT_OF_STOCK', lastConfirmedAt: NOW },
      ]);
    });

    it('upserts inventory and overwrites the previous row', async () => {
      await repo.createPharmacy(pharmacy('ph1'));
      await repo.createMedicine(medicine('cm1'));
      const first = await repo.upsertInventory({ pharmacyId: 'ph1', medicineId: 'cm1', status: 'IN_STOCK', quantity: 5, lastConfirmedAt: NOW });
      expect(first).toEqual({ pharmacyId: 'ph1', medicineId: 'cm1', status: 'IN_STOCK', quantity: 5, lastConfirmedAt: NOW });

      const second = await repo.upsertInventory({ pharmacyId: 'ph1', medicineId: 'cm1', status: 'OUT_OF_STOCK', lastConfirmedAt: NOW + HOUR });
      expect(second).toEqual({ pharmacyId: 'ph1', medicineId: 'cm1', status: 'OUT_OF_STOCK', lastConfirmedAt: NOW + HOUR });
      expect(noNulls(second)).toBe(true);
      expect(await repo.listInventory('ph1')).toEqual([second]);
    });

    it('finds inventory only for the requested pharmacy and medicine pairs', async () => {
      await repo.createPharmacy(pharmacy('ph1'));
      await repo.createPharmacy(pharmacy('ph2'));
      await repo.createMedicine(medicine('cm1'));
      await repo.createMedicine(medicine('cm2'));
      for (const [pharmacyId, medicineId] of [['ph1', 'cm1'], ['ph1', 'cm2'], ['ph2', 'cm1']]) {
        await repo.upsertInventory({ pharmacyId, medicineId, status: 'IN_STOCK', lastConfirmedAt: NOW });
      }
      const pairs = (rows: { pharmacyId: string; medicineId: string }[]) => rows.map(r => `${r.pharmacyId}/${r.medicineId}`).sort();
      expect(pairs(await repo.findInventory(['ph1'], ['cm1']))).toEqual(['ph1/cm1']);
      expect(pairs(await repo.findInventory(['ph1', 'ph2'], ['cm1']))).toEqual(['ph1/cm1', 'ph2/cm1']);
      expect(await repo.findInventory([], ['cm1'])).toEqual([]);
      expect(await repo.findInventory(['ph1'], [])).toEqual([]);
    });
  });

  describe('searches', () => {
    it('round-trips a search and deletes it', async () => {
      const s = search('s1');
      await repo.createSearch(s);
      expect(await repo.getSearch('s1')).toEqual(s);
      await repo.deleteSearch('s1');
      expect(await repo.getSearch('s1')).toBeUndefined();
    });

    it('returns undefined for an unknown search', async () => {
      expect(await repo.getSearch('nope')).toBeUndefined();
    });
  });

  describe('reservations', () => {
    it('round-trips a reservation', async () => {
      await seedParents(repo);
      const r = reservation('r1');
      await repo.createReservation(r);
      expect(await repo.getReservation('r1')).toEqual(r);
      expect(await repo.getReservation('nope')).toBeUndefined();
    });

    it('finds the pending, unexpired reservation for a search', async () => {
      await seedParents(repo);
      await repo.createReservation(reservation('expired', { ...await ownSearch(repo, 's2'), expiresAt: NOW - 1, createdAt: NOW - 100 }));
      await repo.createReservation(reservation('confirmed', { status: 'CONFIRMED', createdAt: NOW - 10 }));
      await repo.createReservation(reservation('live', { createdAt: NOW - 50 }));
      expect((await repo.findPendingReservationForSearch('s1', NOW))?.id).toBe('live');
      expect(await repo.findPendingReservationForSearch('s2', NOW)).toBeUndefined();
      expect(await repo.findPendingReservationForSearch('other', NOW)).toBeUndefined();
    });

    it('returns the latest pending, unexpired reservation for a pharmacy', async () => {
      await seedParents(repo);
      await repo.createPharmacy(pharmacy('ph2'));
      await repo.createReservation(reservation('older', { createdAt: NOW - 200 }));
      await repo.createReservation(reservation('latest', { ...await ownSearch(repo, 's2'), createdAt: NOW - 100 }));
      await repo.createReservation(reservation('expired', { ...await ownSearch(repo, 's3'), createdAt: NOW - 10, expiresAt: NOW - 1 }));
      await repo.createReservation(reservation('other-pharmacy', { ...await ownSearch(repo, 's4'), pharmacyId: 'ph2', createdAt: NOW - 1 }));
      expect((await repo.findLatestPendingReservationForPharmacy('ph1', NOW))?.id).toBe('latest');
    });

    it('refuses a duplicate id and a second pending reservation for one search', async () => {
      await seedParents(repo);
      expect(await repo.createReservation(reservation('r1'))).toBe(true);
      expect(await repo.createReservation(reservation('r1', await ownSearch(repo, 's2')))).toBe(false);
      expect(await repo.createReservation(reservation('r2'))).toBe(false);
      // A non-pending row does not block, and once r1 is answered a new pending one is allowed.
      expect(await repo.createReservation(reservation('r3', { status: 'CANCELLED' }))).toBe(true);
      await repo.transitionReservation('r1', 'PENDING', 'CANCELLED');
      expect(await repo.createReservation(reservation('r4'))).toBe(true);
    });

    it('does not confirm a reservation that expired before the reply, even if not yet swept', async () => {
      await seedParents(repo);
      await repo.createReservation(reservation('r1', { expiresAt: NOW }));
      expect(await repo.transitionReservation('r1', 'PENDING', 'CONFIRMED', NOW)).toBe(false);
      expect(await repo.transitionReservation('r1', 'PENDING', 'CONFIRMED', NOW - 1)).toBe(true);
    });

    it('transitions only from the expected status (compare-and-set)', async () => {
      await seedParents(repo);
      await repo.createReservation(reservation('r1'));
      expect(await repo.transitionReservation('r1', 'PENDING', 'CONFIRMED')).toBe(true);
      expect(await repo.transitionReservation('r1', 'PENDING', 'CANCELLED')).toBe(false);
      expect((await repo.getReservation('r1'))?.status).toBe('CONFIRMED');
    });

    it('expires only pending reservations whose expiresAt has passed', async () => {
      await seedParents(repo);
      await repo.createReservation(reservation('boundary', { expiresAt: NOW }));
      await repo.createReservation(reservation('past', { ...await ownSearch(repo, 's2'), expiresAt: NOW - 1000 }));
      await repo.createReservation(reservation('live', { ...await ownSearch(repo, 's3'), expiresAt: NOW + 1000 }));
      await repo.createReservation(reservation('confirmed', { status: 'CONFIRMED', expiresAt: NOW - 1000 }));

      const expired = await repo.expireReservations(NOW);
      expect(expired.map(r => r.id).sort()).toEqual(['boundary', 'past']);
      expect(expired.every(r => r.status === 'EXPIRED')).toBe(true);
      expect((await repo.getReservation('live'))?.status).toBe('PENDING');
      expect((await repo.getReservation('confirmed'))?.status).toBe('CONFIRMED');
      expect(await repo.expireReservations(NOW)).toEqual([]);
    });
  });

  describe('conversation state', () => {
    const session: CustomerSession = { latitude: CENTRE.latitude, longitude: CENTRE.longitude, pendingMedicineText: 'telma', lastSearchId: 's1', lastSeen: NOW };

    it('round-trips a session and overwrites it on save', async () => {
      expect(await repo.getSession('wa:+919800000001')).toBeUndefined();
      await repo.saveSession('wa:+919800000001', session);
      expect(await repo.getSession('wa:+919800000001')).toEqual(session);

      const next: CustomerSession = { optedOut: true, lastSeen: NOW + 1000 };
      await repo.saveSession('wa:+919800000001', next);
      expect(await repo.getSession('wa:+919800000001')).toEqual(next);
    });

    it('lets only one claim of a message win until it is released, marked or the lease lapses', async () => {
      expect(await repo.claimMessage('msg-1', NOW)).toBe('claimed');
      expect(await repo.claimMessage('msg-1', NOW + 1000)).toBe('busy');
      await repo.releaseMessage('msg-1');
      expect(await repo.claimMessage('msg-1', NOW + 2000)).toBe('claimed');
      // A crashed handler never releases; the lease lets a later retry in.
      expect(await repo.claimMessage('msg-1', NOW + 2000 + MESSAGE_LEASE_MS)).toBe('claimed');
      await repo.markMessageProcessed('msg-1', NOW + 3000);
      await repo.releaseMessage('msg-1');
      expect(await repo.claimMessage('msg-1', NOW + 10 * MESSAGE_LEASE_MS)).toBe('done');
      expect(await repo.claimMessage('msg-2', NOW)).toBe('claimed');
    });

    it('prunes processed messages older than 6h and sessions idle over 24h', async () => {
      await repo.markMessageProcessed('old-msg', NOW - 6 * HOUR - 1);
      await repo.markMessageProcessed('recent-msg', NOW - 5 * HOUR);
      await repo.saveSession('idle', { lastSeen: NOW - DAY - 1 });
      await repo.saveSession('active', { lastSeen: NOW - DAY + HOUR });

      await repo.pruneEphemeral(NOW);

      expect(await repo.claimMessage('old-msg', NOW)).toBe('claimed');
      expect(await repo.claimMessage('recent-msg', NOW)).toBe('done');
      expect(await repo.getSession('idle')).toBeUndefined();
      expect(await repo.getSession('active')).toEqual({ lastSeen: NOW - DAY + HOUR });
    });
  });

  describe('prescription links', () => {
    const link = (tokenHash: string, expiresAt = NOW + HOUR) => ({ tokenHash, reservationId: 'r1', mediaId: `media-${tokenHash}`, expiresAt });
    beforeEach(async () => {
      await seedParents(repo);
      await repo.createReservation(reservation('r1', { status: 'CONFIRMED' }));
    });

    it('finds only the confirmed reservation of a search', async () => {
      expect(await repo.findConfirmedReservationForSearch('s1')).toMatchObject({ id: 'r1', status: 'CONFIRMED' });
      await repo.createReservation(reservation('r2', await ownSearch(repo, 's2')));
      expect(await repo.findConfirmedReservationForSearch('s2')).toBeUndefined();
      expect(await repo.findConfirmedReservationForSearch('nope')).toBeUndefined();
    });

    it('shows a link until it is consumed, and lets only one consume win', async () => {
      await repo.createPrescriptionLink(link('h1'));
      expect(await repo.getPrescriptionLink('h1', NOW)).toEqual(link('h1'));
      expect(await repo.getPrescriptionLink('unknown', NOW)).toBeUndefined();
      const wins = await Promise.all([repo.consumePrescriptionLink('h1', NOW), repo.consumePrescriptionLink('h1', NOW)]);
      expect(wins.filter(Boolean)).toHaveLength(1);
      expect(await repo.getPrescriptionLink('h1', NOW)).toBeUndefined();
      expect(await repo.consumePrescriptionLink('unknown', NOW)).toBe(false);
    });

    it('treats a link as dead from its expiry instant, and prunes expired links', async () => {
      await repo.createPrescriptionLink(link('boundary', NOW));
      await repo.createPrescriptionLink(link('live'));
      expect(await repo.getPrescriptionLink('boundary', NOW)).toBeUndefined();
      expect(await repo.consumePrescriptionLink('boundary', NOW)).toBe(false);
      await repo.pruneEphemeral(NOW);
      expect(await repo.getPrescriptionLink('live', NOW)).toEqual(link('live'));
      // Pruned, so the same hash can be stored again; a live duplicate is refused.
      await repo.createPrescriptionLink(link('boundary', NOW + HOUR));
      await expect(repo.createPrescriptionLink(link('live'))).rejects.toThrow();
    });
  });

  describe('analytics', () => {
    it('ranks nearby demand the pharmacy does not stock, by distinct customers, inside the window', async () => {
      await repo.createPharmacy(pharmacy('ph1'));
      for (const [id, brandName] of [['dA', 'Alpha'], ['dB', 'Beta'], ['dC', 'Gamma']]) await repo.createMedicine(medicine(id, { brandName, normalizedName: brandName.toLowerCase() }));
      await repo.upsertInventory({ pharmacyId: 'ph1', medicineId: 'dC', status: 'IN_STOCK', lastConfirmedAt: NOW });
      await repo.upsertInventory({ pharmacyId: 'ph1', medicineId: 'dB', status: 'OUT_OF_STOCK', lastConfirmedAt: NOW });
      const items = (...ids: string[]) => [{ rawInput: 'free text' }, ...ids.map(medicineId => ({ rawInput: medicineId, medicineId }))];
      await repo.createSearch(search('q1', { customerId: 'c1', items: items('dA', 'dB', 'dC') }));
      await repo.createSearch(search('q2', { customerId: 'c2', items: items('dA') }));
      await repo.createSearch(search('q3', { customerId: 'c1', items: items('dA') }));
      await repo.createSearch(search('far', { customerId: 'c3', items: items('dB'), latitude: CENTRE.latitude + 1 }));
      await repo.createSearch(search('old', { customerId: 'c4', items: items('dB'), createdAt: NOW - 40 * DAY }));

      expect(await repo.demandNear('ph1', NOW - 30 * DAY, 5)).toEqual([
        { medicineId: 'dA', brandName: 'Alpha', customers: 2 },
        { medicineId: 'dB', brandName: 'Beta', customers: 1 },
      ]);
      expect(await repo.demandNear('ph1', NOW - 30 * DAY, 1)).toEqual([{ medicineId: 'dA', brandName: 'Alpha', customers: 2 }]);
      expect(await repo.demandNear('unknown', NOW - 30 * DAY, 5)).toEqual([]);
    });

    it('reports zeros and a zero success rate on an empty store', async () => {
      expect(await repo.overview()).toEqual({ searches: 0, uniqueCustomers: 0, successfulSearches: 0, successRate: 0, reservations: 0, completedReservations: 0 });
    });

    it('counts searches, successes, customers, reservations and confirmed reservations', async () => {
      await seedParents(repo);
      await repo.createSearch(search('s2', { status: 'EXPIRED', customerId: 'wa:+919800000001' }));
      await repo.createSearch(search('s3', { customerId: 'wa:+919800000002' }));
      await repo.createReservation(reservation('r1', { status: 'CONFIRMED' }));
      await repo.createReservation(reservation('r2'));

      const overview = await repo.overview();
      expect(overview).toEqual({ searches: 3, uniqueCustomers: 2, successfulSearches: 2, successRate: 2 / 3, reservations: 2, completedReservations: 1 });
      expect(noNulls(overview)).toBe(true);
    });

    it('counts leads per pharmacy since a timestamp, including only reservations created at or after it', async () => {
      await seedParents(repo);
      await repo.createPharmacy(pharmacy('ph2', { name: 'Second' }));
      await repo.createReservation(reservation('before', { createdAt: NOW - 10 }));
      await repo.createReservation(reservation('confirmed', { status: 'CONFIRMED', createdAt: NOW }));
      // Same search confirmed again at the same shop: one billable lead, not two.
      await repo.createReservation(reservation('again', { status: 'CONFIRMED', createdAt: NOW + 5 }));
      await repo.createReservation(reservation('pending', { ...await ownSearch(repo, 's2'), createdAt: NOW + 10 }));
      await repo.createReservation(reservation('other', { pharmacyId: 'ph2', status: 'CANCELLED', createdAt: NOW + 20 }));

      const leads = await repo.pharmacyLeads(NOW);
      expect(leads).toEqual([
        { pharmacyId: 'ph1', name: 'Pharmacy ph1', reservations: 3, confirmed: 1 },
        { pharmacyId: 'ph2', name: 'Second', reservations: 1, confirmed: 0 },
      ]);
      expect(await repo.pharmacyLeads(NOW + 100)).toEqual([]);
      // `until` is exclusive, so consecutive months never double count.
      expect(await repo.pharmacyLeads(NOW, NOW + 10)).toEqual([{ pharmacyId: 'ph1', name: 'Pharmacy ph1', reservations: 2, confirmed: 1 }]);
    });
  });
});
