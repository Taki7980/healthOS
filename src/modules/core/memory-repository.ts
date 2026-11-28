import type { Availability, CustomerSession, Inventory, Medicine, Pharmacy, PrescriptionLink, Reservation, ReservationStatus, Search } from './domain.js';
import { distanceKm } from './domain.js';
import { seedData } from './seed.js';
import { MESSAGE_LEASE_MS, type ClaimResult, type Overview, type Repository } from './repository.js';

export class MemoryRepository implements Repository {
  private pharmacies: Pharmacy[];
  private medicines: Medicine[];
  private inventory: Inventory[];
  private searches: Search[] = [];
  private reservations: Reservation[] = [];
  private sessions = new Map<string, CustomerSession>();
  private processed = new Map<string, { at: number; done: boolean }>();
  private prescriptions = new Map<string, PrescriptionLink>();

  constructor(data = seedData()) {
    this.pharmacies = structuredClone(data.pharmacies);
    this.medicines = structuredClone(data.medicines);
    this.inventory = structuredClone(data.inventory);
  }
  async listPharmacies() { return structuredClone(this.pharmacies); }
  async getPharmacy(id: string) { const x = this.pharmacies.find(p => p.id === id); return x && structuredClone(x); }
  async findPharmacyByPhone(phoneNumber: string) { const x = this.pharmacies.find(p => p.phoneNumber === phoneNumber); return x && structuredClone(x); }
  async findSearchablePharmaciesNear(lat: number, lon: number, radius: number, now: number) { return structuredClone(this.pharmacies.filter(p => p.active && (p.subscriptionActiveUntil ?? 0) > now && distanceKm(lat, lon, p.latitude, p.longitude) <= Math.min(radius, p.searchRadiusKm))); }
  async createPharmacy(p: Pharmacy) { this.pharmacies.push(structuredClone(p)); }
  async updatePharmacy(id: string, patch: Partial<Omit<Pharmacy, 'id'>>) { const x = this.pharmacies.find(p => p.id === id); if (!x) return; Object.assign(x, structuredClone(patch)); return structuredClone(x); }
  async listMedicines() { return structuredClone(this.medicines); }
  async createMedicine(m: Medicine) { this.medicines.push(structuredClone(m)); }
  async listInventory(id: string) { return structuredClone(this.inventory.filter(x => x.pharmacyId === id)); }
  async findInventory(pharmacyIds: string[], medicineIds: string[]) { return structuredClone(this.inventory.filter(x => pharmacyIds.includes(x.pharmacyId) && medicineIds.includes(x.medicineId))); }
  async upsertInventory(row: { pharmacyId: string; medicineId: string; status: Availability; quantity?: number; lastConfirmedAt: number }) { const old = this.inventory.find(x => x.pharmacyId === row.pharmacyId && x.medicineId === row.medicineId); // Replace, not merge: an upsert without quantity must clear a stale one.
    this.inventory = this.inventory.filter(x => x !== old); const { quantity, ...rest } = row; this.inventory.push(quantity === undefined ? { ...rest } : { ...rest, quantity }); return structuredClone(this.inventory.find(x => x.pharmacyId === row.pharmacyId && x.medicineId === row.medicineId)!); }
  async createSearch(x: Search) { this.searches.push(structuredClone(x)); }
  async getSearch(id: string) { const x = this.searches.find(s => s.id === id); return x && structuredClone(x); }
  async deleteSearch(id: string) { this.searches = this.searches.filter(s => s.id !== id); }
  async createReservation(x: Reservation) { if (this.reservations.some(r => r.id === x.id || (x.status === 'PENDING' && r.searchId === x.searchId && r.status === 'PENDING'))) return false; this.reservations.push(structuredClone(x)); return true; }
  async getReservation(id: string) { const x = this.reservations.find(r => r.id.toLowerCase() === id.toLowerCase()); return x && structuredClone(x); }
  async findPendingReservationForSearch(id: string, now: number) { const x = this.reservations.find(r => r.searchId === id && r.status === 'PENDING' && r.expiresAt > now); return x && structuredClone(x); }
  async findLatestPendingReservationForPharmacy(id: string, now: number) { const x = this.reservations.filter(r => r.pharmacyId === id && r.status === 'PENDING' && r.expiresAt > now).sort((a,b) => b.createdAt-a.createdAt)[0]; return x && structuredClone(x); }
  async transitionReservation(id: string, from: ReservationStatus, to: ReservationStatus, aliveAt?: number) { const x = this.reservations.find(r => r.id.toLowerCase() === id.toLowerCase()); if (!x || x.status !== from || (aliveAt !== undefined && x.expiresAt <= aliveAt)) return false; x.status = to; return true; }
  async expireReservations(now: number) { const expired: Reservation[] = []; for (const x of this.reservations) if (x.status === 'PENDING' && x.expiresAt <= now) { x.status = 'EXPIRED'; expired.push(structuredClone(x)); } return expired; }
  async findConfirmedReservationForSearch(id: string) { const x = this.reservations.filter(r => r.searchId === id && r.status === 'CONFIRMED').sort((a,b) => b.createdAt-a.createdAt)[0]; return x && structuredClone(x); }
  async createPrescriptionLink(link: PrescriptionLink) { if (this.prescriptions.has(link.tokenHash)) throw new Error('duplicate prescription token'); this.prescriptions.set(link.tokenHash, structuredClone(link)); }
  async getPrescriptionLink(hash: string, now: number) { const x = this.prescriptions.get(hash); return x && x.viewedAt === undefined && x.expiresAt > now ? structuredClone(x) : undefined; }
  async consumePrescriptionLink(hash: string, now: number) { const x = this.prescriptions.get(hash); if (!x || x.viewedAt !== undefined || x.expiresAt <= now) return false; x.viewedAt = now; return true; }
  async getSession(id: string) { const x = this.sessions.get(id); return x && structuredClone(x); }
  async saveSession(id: string, x: CustomerSession) { this.sessions.set(id, structuredClone(x)); }
  async claimMessage(id: string, now: number): Promise<ClaimResult> { const x = this.processed.get(id); if (x?.done) return 'done'; if (x && now - x.at < MESSAGE_LEASE_MS) return 'busy'; this.processed.set(id, { at: now, done: false }); return 'claimed'; }
  async markMessageProcessed(id: string, now: number) { this.processed.set(id, { at: now, done: true }); }
  async releaseMessage(id: string) { if (this.processed.get(id)?.done === false) this.processed.delete(id); }
  async pruneEphemeral(now: number) { for (const [id,x] of this.processed) if (now-x.at > 21_600_000) this.processed.delete(id); for (const [id,s] of this.sessions) if (now-s.lastSeen > 86_400_000) this.sessions.delete(id); for (const [h,x] of this.prescriptions) if (x.expiresAt <= now) this.prescriptions.delete(h); }
  async overview(): Promise<Overview> { const total=this.searches.length, successful=this.searches.filter(s=>s.status==='RESULTS_AVAILABLE').length; return {searches:total,uniqueCustomers:new Set(this.searches.map(s=>s.customerId)).size,successfulSearches:successful,successRate:total?successful/total:0,reservations:this.reservations.length,completedReservations:this.reservations.filter(r=>r.status==='CONFIRMED').length}; }
  async pharmacyLeads(since: number, until = Infinity) { return this.pharmacies.map(p=>{const rows=this.reservations.filter(r=>r.pharmacyId===p.id&&r.createdAt>=since&&r.createdAt<until);return {pharmacyId:p.id,name:p.name,reservations:rows.length,confirmed:new Set(rows.filter(r=>r.status==='CONFIRMED').map(r=>r.searchId)).size};}).filter(x=>x.reservations>0); }
  async demandNear(pharmacyId: string, since: number, limit: number) {
    const p = this.pharmacies.find(x => x.id === pharmacyId); if (!p) return [];
    const stocked = new Set(this.inventory.filter(i => i.pharmacyId === pharmacyId && i.status === 'IN_STOCK').map(i => i.medicineId));
    const customers = new Map<string, Set<string>>();
    for (const s of this.searches) {
      if (s.createdAt < since || distanceKm(p.latitude, p.longitude, s.latitude, s.longitude) > p.searchRadiusKm) continue;
      for (const item of s.items) if (item.medicineId && !stocked.has(item.medicineId)) customers.set(item.medicineId, (customers.get(item.medicineId) ?? new Set()).add(s.customerId));
    }
    return [...customers].flatMap(([medicineId, set]) => { const m = this.medicines.find(x => x.id === medicineId); return m ? [{ medicineId, brandName: m.brandName, customers: set.size }] : []; })
      .sort((a, b) => b.customers - a.customers || a.brandName.localeCompare(b.brandName)).slice(0, limit);
  }
}
