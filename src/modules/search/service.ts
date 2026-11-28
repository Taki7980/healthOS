import { randomUUID } from 'node:crypto';
import { distanceKm, type Search } from '../core/domain.js';
import type { Repository } from '../core/repository.js';
import { settings } from '../../config/env.js';
import { matchMedicine } from './match.js';

export async function runSearch(repo: Repository, input: { customerId: string; latitude: number; longitude: number; medicines: string[] }, now = Date.now()) {
  const medicines = input.medicines.slice(0, 10).map(x => x.trim().slice(0, 60)).filter(Boolean);
  const catalog = await repo.listMedicines();
  const matches = medicines.map(rawInput => ({ rawInput, medicine: matchMedicine(rawInput, catalog) }));
  const items = matches.map(({ rawInput, medicine }) => ({ rawInput, medicineId: medicine?.id }));
  const pharmacies = await repo.findSearchablePharmaciesNear(input.latitude, input.longitude, settings.searchRadiusKm, now);
  const stock = await repo.findInventory(pharmacies.map(p => p.id), items.flatMap(i => i.medicineId ? [i.medicineId] : []));
  const results = pharmacies.map(pharmacy => {
    const fresh = stock.filter(row => row.pharmacyId === pharmacy.id && row.status === 'IN_STOCK' && now - row.lastConfirmedAt <= settings.inventoryFreshMs);
    const matched = items.filter(i => i.medicineId && fresh.some(row => row.medicineId === i.medicineId)).length;
    // Oldest confirmation among the matched rows: the honest "stock checked X min ago" for the whole basket.
    const stockConfirmedAt = fresh.length ? Math.min(...fresh.map(row => row.lastConfirmedAt)) : undefined;
    return { pharmacy, matched, total: items.length, distanceKm: distanceKm(input.latitude, input.longitude, pharmacy.latitude, pharmacy.longitude), stockConfirmedAt };
  }).sort((a,b) => b.matched-a.matched || a.distanceKm-b.distanceKm);
  const search: Search = { id: randomUUID(), customerId: input.customerId, latitude: input.latitude, longitude: input.longitude, items, status: results.some(x=>x.matched>0)?'RESULTS_AVAILABLE':'SEARCHING', createdAt: now, resultPharmacyIds: results.filter(x=>x.matched>0).slice(0,3).map(x=>x.pharmacy.id) };
  await repo.createSearch(search);
  return {
    searchId: search.id,
    results,
    unmatched: matches.filter(m => !m.medicine).map(m => m.rawInput),
    prescriptionRequired: matches.flatMap(m => m.medicine?.requiresPrescription ? [m.medicine.brandName] : []),
  };
}
