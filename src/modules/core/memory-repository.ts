import type { Availability, CustomerSession, Inventory, Medicine, Pharmacy, PrescriptionLink, Reservation, ReservationStatus, Search } from './domain.js';
import { distanceKm } from './domain.js';
import { seedData } from './seed.js';
import { MESSAGE_LEASE_MS, type ClaimResult, type Overview, type Repository } from './repository.js';

const clonePharmacy = (p: Pharmacy): Pharmacy => ({ ...p });
const cloneMedicine = (m: Medicine): Medicine => ({ ...m, aliases: [...m.aliases] });
const cloneInventory = (i: Inventory): Inventory => ({ ...i });
const cloneSearch = (s: Search): Search => ({ ...s, items: s.items.map(x => ({ ...x })), resultPharmacyIds: [...s.resultPharmacyIds] });
const cloneReservation = (r: Reservation): Reservation => ({ ...r });
const cloneSession = (s: CustomerSession): CustomerSession => ({ ...s });
const clonePrescription = (p: PrescriptionLink): PrescriptionLink => ({ ...p });

export class MemoryRepository implements Repository {
  private pharmacies: Pharmacy[] = [];
  private pharmaciesById = new Map<string, Pharmacy>();
  private pharmaciesByPhone = new Map<string, Pharmacy>();

  private medicines: Medicine[] = [];
  private medicinesById = new Map<string, Medicine>();
  private medicinesByNorm = new Map<string, Medicine>();

  private inventoryByPharmacy = new Map<string, Map<string, Inventory>>();

  private searchesById = new Map<string, Search>();

  private reservations: Reservation[] = [];
  private reservationsByLowerId = new Map<string, Reservation>();
  private reservationsBySearch = new Map<string, Reservation[]>();
  private reservationsByPharmacy = new Map<string, Reservation[]>();
  private pendingReservations = new Set<Reservation>();

  private sessions = new Map<string, CustomerSession>();
  private processed = new Map<string, { at: number; done: boolean }>();
  private prescriptions = new Map<string, PrescriptionLink>();

  constructor(data = seedData()) {
    for (const p of data.pharmacies) {
      const copy = clonePharmacy(p);
      this.pharmacies.push(copy);
      this.pharmaciesById.set(copy.id, copy);
      this.pharmaciesByPhone.set(copy.phoneNumber, copy);
    }
    for (const m of data.medicines) {
      const copy = cloneMedicine(m);
      this.medicines.push(copy);
      this.medicinesById.set(copy.id, copy);
      this.medicinesByNorm.set(copy.normalizedName, copy);
    }
    for (const inv of data.inventory) {
      let byMed = this.inventoryByPharmacy.get(inv.pharmacyId);
      if (!byMed) {
        byMed = new Map();
        this.inventoryByPharmacy.set(inv.pharmacyId, byMed);
      }
      byMed.set(inv.medicineId, cloneInventory(inv));
    }
  }

  async listPharmacies() { return this.pharmacies.map(clonePharmacy); }
  async getPharmacy(id: string) { const x = this.pharmaciesById.get(id); return x && clonePharmacy(x); }
  async findPharmacyByPhone(phoneNumber: string) { const x = this.pharmaciesByPhone.get(phoneNumber); return x && clonePharmacy(x); }
  async findSearchablePharmaciesNear(lat: number, lon: number, radius: number, now: number) {
    const out: Pharmacy[] = [];
    for (const p of this.pharmacies) {
      if (p.active && (p.subscriptionActiveUntil ?? 0) > now && distanceKm(lat, lon, p.latitude, p.longitude) <= Math.min(radius, p.searchRadiusKm)) {
        out.push(clonePharmacy(p));
      }
    }
    return out;
  }
  async createPharmacy(p: Pharmacy) {
    const copy = clonePharmacy(p);
    this.pharmacies.push(copy);
    this.pharmaciesById.set(copy.id, copy);
    this.pharmaciesByPhone.set(copy.phoneNumber, copy);
  }
  async updatePharmacy(id: string, patch: Partial<Omit<Pharmacy, 'id'>>) {
    const x = this.pharmaciesById.get(id);
    if (!x) return;
    if (patch.phoneNumber !== undefined && patch.phoneNumber !== x.phoneNumber) {
      this.pharmaciesByPhone.delete(x.phoneNumber);
      this.pharmaciesByPhone.set(patch.phoneNumber, x);
    }
    Object.assign(x, patch);
    return clonePharmacy(x);
  }

  async listMedicines() { return this.medicines.map(cloneMedicine); }
  async getMedicine(id: string) { const x = this.medicinesById.get(id); return x && cloneMedicine(x); }
  async getMedicineByNormalizedName(normalizedName: string) { const x = this.medicinesByNorm.get(normalizedName); return x && cloneMedicine(x); }
  async hasPrescriptionRequired(medicineIds: string[]) {
    for (const id of medicineIds) {
      if (this.medicinesById.get(id)?.requiresPrescription) return true;
    }
    return false;
  }
  async createMedicine(m: Medicine) {
    const copy = cloneMedicine(m);
    this.medicines.push(copy);
    this.medicinesById.set(copy.id, copy);
    this.medicinesByNorm.set(copy.normalizedName, copy);
  }

  async listInventory(id: string) {
    const byMed = this.inventoryByPharmacy.get(id);
    return byMed ? [...byMed.values()].map(cloneInventory) : [];
  }
  async findInventory(pharmacyIds: string[], medicineIds: string[]) {
    if (!pharmacyIds.length || !medicineIds.length) return [];
    const out: Inventory[] = [];
    const seenPharmacies = new Set<string>();
    const uniqueMedicines = medicineIds.length > 1 ? [...new Set(medicineIds)] : medicineIds;
    for (const pid of pharmacyIds) {
      if (seenPharmacies.has(pid)) continue;
      seenPharmacies.add(pid);
      const byMed = this.inventoryByPharmacy.get(pid);
      if (!byMed) continue;
      for (const mid of uniqueMedicines) {
        const row = byMed.get(mid);
        if (row) out.push(cloneInventory(row));
      }
    }
    return out;
  }
  async upsertInventory(row: { pharmacyId: string; medicineId: string; status: Availability; quantity?: number; lastConfirmedAt: number }) {
    let byMed = this.inventoryByPharmacy.get(row.pharmacyId);
    if (!byMed) {
      byMed = new Map();
      this.inventoryByPharmacy.set(row.pharmacyId, byMed);
    }
    // Replace, not merge: an upsert without quantity must clear a stale one.
    const { quantity, ...rest } = row;
    const stored: Inventory = quantity === undefined ? { ...rest } : { ...rest, quantity };
    byMed.set(row.medicineId, stored);
    return cloneInventory(stored);
  }
  async upsertInventoryBatch(rows: { pharmacyId: string; medicineId: string; status: Availability; quantity?: number; lastConfirmedAt: number }[]) {
    for (const row of rows) {
      let byMed = this.inventoryByPharmacy.get(row.pharmacyId);
      if (!byMed) {
        byMed = new Map();
        this.inventoryByPharmacy.set(row.pharmacyId, byMed);
      }
      const { quantity, ...rest } = row;
      byMed.set(row.medicineId, quantity === undefined ? { ...rest } : { ...rest, quantity });
    }
  }

  async createSearch(x: Search) { this.searchesById.set(x.id, cloneSearch(x)); }
  async getSearch(id: string) { const x = this.searchesById.get(id); return x && cloneSearch(x); }
  async deleteSearch(id: string) { this.searchesById.delete(id); }

  async createReservation(x: Reservation) {
    const lowerId = x.id.toLowerCase();
    if (this.reservationsByLowerId.has(lowerId)) return false;
    const bySearch = this.reservationsBySearch.get(x.searchId);
    if (x.status === 'PENDING' && bySearch?.some(r => r.status === 'PENDING')) return false;
    const copy = cloneReservation(x);
    this.reservations.push(copy);
    this.reservationsByLowerId.set(lowerId, copy);
    if (bySearch) bySearch.push(copy);
    else this.reservationsBySearch.set(copy.searchId, [copy]);
    const byPharmacy = this.reservationsByPharmacy.get(copy.pharmacyId);
    if (byPharmacy) byPharmacy.push(copy);
    else this.reservationsByPharmacy.set(copy.pharmacyId, [copy]);
    if (copy.status === 'PENDING') this.pendingReservations.add(copy);
    return true;
  }
  async getReservation(id: string) { const x = this.reservationsByLowerId.get(id.toLowerCase()); return x && cloneReservation(x); }
  async findPendingReservationForSearch(id: string, now: number) {
    const list = this.reservationsBySearch.get(id);
    if (!list) return undefined;
    const x = list.find(r => r.status === 'PENDING' && r.expiresAt > now);
    return x && cloneReservation(x);
  }
  async findLatestPendingReservationForPharmacy(id: string, now: number) {
    const list = this.reservationsByPharmacy.get(id);
    if (!list) return undefined;
    let best: Reservation | undefined;
    for (const r of list) {
      if (r.status === 'PENDING' && r.expiresAt > now && (!best || r.createdAt > best.createdAt)) best = r;
    }
    return best && cloneReservation(best);
  }
  async transitionReservation(id: string, from: ReservationStatus, to: ReservationStatus, aliveAt?: number) {
    const x = this.reservationsByLowerId.get(id.toLowerCase());
    if (!x || x.status !== from || (aliveAt !== undefined && x.expiresAt <= aliveAt)) return false;
    x.status = to;
    if (from === 'PENDING' && to !== 'PENDING') this.pendingReservations.delete(x);
    else if (to === 'PENDING') this.pendingReservations.add(x);
    return true;
  }
  async expireReservations(now: number) {
    const expired: Reservation[] = [];
    for (const x of this.pendingReservations) {
      if (x.expiresAt <= now) {
        x.status = 'EXPIRED';
        this.pendingReservations.delete(x);
        expired.push(cloneReservation(x));
      }
    }
    return expired;
  }
  async findConfirmedReservationForSearch(id: string) {
    const list = this.reservationsBySearch.get(id);
    if (!list) return undefined;
    let best: Reservation | undefined;
    for (const r of list) {
      if (r.status === 'CONFIRMED' && (!best || r.createdAt > best.createdAt)) best = r;
    }
    return best && cloneReservation(best);
  }

  async createPrescriptionLink(link: PrescriptionLink) {
    if (this.prescriptions.has(link.tokenHash)) throw new Error('duplicate prescription token');
    this.prescriptions.set(link.tokenHash, clonePrescription(link));
  }
  async getPrescriptionLink(hash: string, now: number) {
    const x = this.prescriptions.get(hash);
    return x && x.viewedAt === undefined && x.expiresAt > now ? clonePrescription(x) : undefined;
  }
  async consumePrescriptionLink(hash: string, now: number) {
    const x = this.prescriptions.get(hash);
    if (!x || x.viewedAt !== undefined || x.expiresAt <= now) return false;
    x.viewedAt = now;
    return true;
  }

  async getSession(id: string) { const x = this.sessions.get(id); return x && cloneSession(x); }
  async saveSession(id: string, x: CustomerSession) { this.sessions.set(id, cloneSession(x)); }
  async claimMessage(id: string, now: number): Promise<ClaimResult> {
    const x = this.processed.get(id);
    if (x?.done) return 'done';
    if (x && now - x.at < MESSAGE_LEASE_MS) return 'busy';
    this.processed.set(id, { at: now, done: false });
    return 'claimed';
  }
  async markMessageProcessed(id: string, now: number) { this.processed.set(id, { at: now, done: true }); }
  async releaseMessage(id: string) { if (this.processed.get(id)?.done === false) this.processed.delete(id); }
  async pruneEphemeral(now: number) {
    for (const [id, x] of this.processed) if (now - x.at > 21_600_000) this.processed.delete(id);
    for (const [id, s] of this.sessions) if (now - s.lastSeen > 86_400_000) this.sessions.delete(id);
    for (const [h, x] of this.prescriptions) if (x.expiresAt <= now) this.prescriptions.delete(h);
  }

  async overview(): Promise<Overview> {
    const total = this.searchesById.size;
    let successful = 0;
    const customers = new Set<string>();
    for (const s of this.searchesById.values()) {
      if (s.status === 'RESULTS_AVAILABLE') successful++;
      customers.add(s.customerId);
    }
    let completed = 0;
    for (const r of this.reservations) {
      if (r.status === 'CONFIRMED') completed++;
    }
    return {
      searches: total,
      uniqueCustomers: customers.size,
      successfulSearches: successful,
      successRate: total ? successful / total : 0,
      reservations: this.reservations.length,
      completedReservations: completed,
    };
  }
  async pharmacyLeads(since: number, until = Infinity) {
    const stats = new Map<string, { reservations: number; confirmedSearches: Set<string> }>();
    for (const r of this.reservations) {
      if (r.createdAt < since || r.createdAt >= until) continue;
      let entry = stats.get(r.pharmacyId);
      if (!entry) {
        entry = { reservations: 0, confirmedSearches: new Set() };
        stats.set(r.pharmacyId, entry);
      }
      entry.reservations++;
      if (r.status === 'CONFIRMED') entry.confirmedSearches.add(r.searchId);
    }
    const out: { pharmacyId: string; name: string; reservations: number; confirmed: number }[] = [];
    for (const p of this.pharmacies) {
      const entry = stats.get(p.id);
      if (entry) out.push({ pharmacyId: p.id, name: p.name, reservations: entry.reservations, confirmed: entry.confirmedSearches.size });
    }
    return out;
  }
  async demandNear(pharmacyId: string, since: number, limit: number) {
    const p = this.pharmaciesById.get(pharmacyId);
    if (!p) return [];
    const byMed = this.inventoryByPharmacy.get(pharmacyId);
    const customers = new Map<string, Set<string>>();
    for (const s of this.searchesById.values()) {
      if (s.createdAt < since || distanceKm(p.latitude, p.longitude, s.latitude, s.longitude) > p.searchRadiusKm) continue;
      for (const item of s.items) {
        if (!item.medicineId) continue;
        if (byMed?.get(item.medicineId)?.status === 'IN_STOCK') continue;
        let set = customers.get(item.medicineId);
        if (!set) {
          set = new Set();
          customers.set(item.medicineId, set);
        }
        set.add(s.customerId);
      }
    }
    const out: { medicineId: string; brandName: string; customers: number }[] = [];
    for (const [medicineId, set] of customers) {
      const m = this.medicinesById.get(medicineId);
      if (m) out.push({ medicineId, brandName: m.brandName, customers: set.size });
    }
    return out.sort((a, b) => b.customers - a.customers || a.brandName.localeCompare(b.brandName)).slice(0, limit);
  }
}
