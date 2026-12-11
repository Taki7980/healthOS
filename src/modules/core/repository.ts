import type {Availability,CustomerSession,Inventory,Medicine,Pharmacy,PrescriptionLink,Reservation,ReservationStatus,Search} from './domain.js';

// Persistence contract. Implementations: MemoryRepository (tests/dev) and PostgresRepository (production).
// All times are epoch ms. Methods return copies; callers persist changes through update/save methods.
export interface Repository {
  // pharmacies
  listPharmacies(): Promise<Pharmacy[]>;
  getPharmacy(id:string): Promise<Pharmacy|undefined>;
  findPharmacyByPhone(phoneNumber:string): Promise<Pharmacy|undefined>;
  // active, subscriptionActiveUntil > now, within radiusKm of the point (haversine).
  findSearchablePharmaciesNear(latitude:number, longitude:number, radiusKm:number, now:number): Promise<Pharmacy[]>;
  createPharmacy(pharmacy:Pharmacy): Promise<void>;
  updatePharmacy(id:string, patch:Partial<Omit<Pharmacy,'id'>>): Promise<Pharmacy|undefined>;

  // catalog
  listMedicines(): Promise<Medicine[]>;
  getMedicine(id:string): Promise<Medicine|undefined>;
  getMedicineByNormalizedName(normalizedName:string): Promise<Medicine|undefined>;
  hasPrescriptionRequired(medicineIds:string[]): Promise<boolean>;
  createMedicine(medicine:Medicine): Promise<void>;

  // inventory
  listInventory(pharmacyId:string): Promise<Inventory[]>;
  findInventory(pharmacyIds:string[], medicineIds:string[]): Promise<Inventory[]>;
  upsertInventory(row:{pharmacyId:string; medicineId:string; status:Availability; quantity?:number; lastConfirmedAt:number}): Promise<Inventory>;
  upsertInventoryBatch(rows:{pharmacyId:string; medicineId:string; status:Availability; quantity?:number; lastConfirmedAt:number}[]): Promise<void>;

  // searches
  createSearch(search:Search): Promise<void>;
  getSearch(id:string): Promise<Search|undefined>;
  deleteSearch(id:string): Promise<void>;

  // reservations
  // false (nothing written) when the id is taken or the search already has a PENDING reservation; atomic in both stores.
  createReservation(reservation:Reservation): Promise<boolean>;
  getReservation(id:string): Promise<Reservation|undefined>;
  findPendingReservationForSearch(searchId:string, now:number): Promise<Reservation|undefined>;
  // Latest PENDING, unexpired reservation for a pharmacy (lets a pharmacy reply plain "YES").
  findLatestPendingReservationForPharmacy(pharmacyId:string, now:number): Promise<Reservation|undefined>;
  // Compare-and-set: true only if status was `from` (and, with aliveAt, expiresAt > aliveAt). Prevents double confirm/cancel and confirm-after-expiry races.
  transitionReservation(id:string, from:ReservationStatus, to:ReservationStatus, aliveAt?:number): Promise<boolean>;
  // Marks PENDING reservations with expiresAt <= now as EXPIRED; returns them.
  expireReservations(now:number): Promise<Reservation[]>;
  // Latest CONFIRMED reservation for a search: a prescription photo goes only to a shop that said YES.
  findConfirmedReservationForSearch(searchId:string): Promise<Reservation|undefined>;

  // prescriptions (one-time view links)
  createPrescriptionLink(link:PrescriptionLink): Promise<void>;
  // The link while unexpired and unviewed, else undefined. Does not consume it.
  getPrescriptionLink(tokenHash:string, now:number): Promise<PrescriptionLink|undefined>;
  // Atomic: true for exactly one caller, and only while the link is unexpired and unviewed.
  consumePrescriptionLink(tokenHash:string, now:number): Promise<boolean>;

  // conversation state
  getSession(customerId:string): Promise<CustomerSession|undefined>;
  saveSession(customerId:string, session:CustomerSession): Promise<void>;
  // Atomic dedupe: 'claimed' if this caller may handle the message (new id, or an unfinished claim older than the 60 s lease);
  // 'done' if already handled; 'busy' if another delivery is handling it now (the caller must not acknowledge it, or a failure there loses it).
  claimMessage(messageId:string, now:number): Promise<ClaimResult>;
  markMessageProcessed(messageId:string, now:number): Promise<void>;
  // Drops an unfinished claim so the provider's retry is handled, not deduplicated.
  releaseMessage(messageId:string): Promise<void>;
  // Drop processed-message ids older than 6h, sessions idle > 24h and expired prescription links.
  pruneEphemeral(now:number): Promise<void>;

  // analytics
  overview(): Promise<Overview>;
  // Per-pharmacy leads (reservations) created in [since, until); basis for per-lead billing. `confirmed` counts each search once,
  // so a customer re-reserving the same search at the same shop is not billed twice.
  pharmacyLeads(since:number, until?:number): Promise<{pharmacyId:string; name:string; reservations:number; confirmed:number}[]>;
  // Medicines customers searched within the pharmacy's radius since `since` that it does not list IN_STOCK, most distinct customers first.
  demandNear(pharmacyId:string, since:number, limit:number): Promise<{medicineId:string; brandName:string; customers:number}[]>;
}

// How long an unfinished message claim blocks a retry; longer than any single webhook handling.
export const MESSAGE_LEASE_MS = 60_000;
export type ClaimResult = 'claimed' | 'done' | 'busy';

export type Overview = { searches:number; uniqueCustomers:number; successfulSearches:number; successRate:number; reservations:number; completedReservations:number };
