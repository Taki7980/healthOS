import { randomUUID } from 'node:crypto';
import { distanceKm, type Search } from '../core/domain.js';
import type { Repository } from '../core/repository.js';
import { settings } from '../../config/env.js';
import { getMedicineMatcher } from './match.js';

export async function runSearch(repo: Repository, input: { customerId: string; latitude: number; longitude: number; medicines: string[] }, now = Date.now()) {
  const medicines = input.medicines.slice(0, 10).map(x => x.trim().slice(0, 60)).filter(Boolean);
  const [catalog, pharmacies] = await Promise.all([
    repo.listMedicines(),
    repo.findSearchablePharmaciesNear(input.latitude, input.longitude, settings.searchRadiusKm, now),
  ]);
  const matcher = getMedicineMatcher(catalog);
  const matches = medicines.map(rawInput => ({ rawInput, medicine: matcher.match(rawInput) }));
  const items = matches.map(({ rawInput, medicine }) => ({ rawInput, medicineId: medicine?.id }));
  const matchedMedicineIds = [...new Set(items.flatMap(i => i.medicineId ? [i.medicineId] : []))];
  const stock = pharmacies.length && matchedMedicineIds.length
    ? await repo.findInventory(pharmacies.map(p => p.id), matchedMedicineIds)
    : [];

  // Single O(S) pass: group fresh IN_STOCK rows per pharmacy with oldest confirmation timestamp.
  const freshByPharmacy = new Map<string, { medicineIds: Set<string>; oldestConfirmedAt: number }>();
  for (const row of stock) {
    if (row.status !== 'IN_STOCK' || now - row.lastConfirmedAt > settings.inventoryFreshMs) continue;
    let entry = freshByPharmacy.get(row.pharmacyId);
    if (!entry) {
      entry = { medicineIds: new Set(), oldestConfirmedAt: row.lastConfirmedAt };
      freshByPharmacy.set(row.pharmacyId, entry);
    } else if (row.lastConfirmedAt < entry.oldestConfirmedAt) {
      entry.oldestConfirmedAt = row.lastConfirmedAt;
    }
    entry.medicineIds.add(row.medicineId);
  }

  const results = pharmacies.map(pharmacy => {
    const entry = freshByPharmacy.get(pharmacy.id);
    let matched = 0;
    if (entry) {
      for (const item of items) {
        if (item.medicineId && entry.medicineIds.has(item.medicineId)) matched++;
      }
    }
    // Oldest confirmation among the matched rows: the honest "stock checked X min ago" for the whole basket.
    return {
      pharmacy,
      matched,
      total: items.length,
      distanceKm: distanceKm(input.latitude, input.longitude, pharmacy.latitude, pharmacy.longitude),
      stockConfirmedAt: entry?.oldestConfirmedAt,
    };
  }).sort((a, b) => b.matched - a.matched || a.distanceKm - b.distanceKm);

  const hasMatch = results.length > 0 && results[0].matched > 0;
  const resultPharmacyIds: string[] = [];
  for (let i = 0; i < results.length && resultPharmacyIds.length < 3; i++) {
    if (results[i].matched > 0) resultPharmacyIds.push(results[i].pharmacy.id);
    else break;
  }

  const search: Search = {
    id: randomUUID(),
    customerId: input.customerId,
    latitude: input.latitude,
    longitude: input.longitude,
    items,
    status: hasMatch ? 'RESULTS_AVAILABLE' : 'SEARCHING',
    createdAt: now,
    resultPharmacyIds,
  };
  await repo.createSearch(search);
  return {
    searchId: search.id,
    results,
    unmatched: matches.filter(m => !m.medicine).map(m => m.rawInput),
    prescriptionRequired: matches.flatMap(m => m.medicine?.requiresPrescription ? [m.medicine.brandName] : []),
  };
}
