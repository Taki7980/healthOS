import type {Availability} from '../core/domain.js';

// One vocabulary for the WhatsApp STOCK command and the CSV import: YES, NO, or a whole-number quantity (0 means out of stock).
export function parseStock(raw: string): {status: Availability; quantity?: number} | undefined {
  const value = raw.trim().toUpperCase();
  if (value === 'YES') return {status: 'IN_STOCK'};
  if (value === 'NO') return {status: 'OUT_OF_STOCK'};
  if (!/^\d{1,6}$/.test(value)) return undefined;
  const quantity = Number(value);
  return {status: quantity === 0 ? 'OUT_OF_STOCK' : 'IN_STOCK', quantity};
}
