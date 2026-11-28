import type { Repository } from '../../modules/core/repository.js';
import { seedData } from '../../modules/core/seed.js';

// Inserts the demo catalog only when no medicines exist yet, so reruns are no-ops.
export const seedDemo = async (repo: Repository, now = Date.now()): Promise<boolean> => {
  if ((await repo.listMedicines()).length > 0) return false;
  const { pharmacies, medicines, inventory } = seedData(now);
  for (const pharmacy of pharmacies) await repo.createPharmacy(pharmacy);
  for (const medicine of medicines) await repo.createMedicine(medicine);
  for (const row of inventory) await repo.upsertInventory(row);
  return true;
};
