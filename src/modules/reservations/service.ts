import { randomInt } from 'node:crypto';
import type { Reservation } from '../core/domain.js';
import type { Repository } from '../core/repository.js';
import type { MessagingProvider } from '../../infrastructure/messaging/providers.js';
import { env, settings } from '../../config/env.js';
import { sessionLang, t } from '../whatsapp/i18n.js';

export const PHARMACY_UNREACHABLE = 'Could not reach the pharmacy';
// Prescription photos need a public URL for the one-time link and a provider that can fetch media.
export const prescriptionsEnabled = (messaging: MessagingProvider) => Boolean(env.PUBLIC_BASE_URL && messaging.downloadMedia);
const customerMessages = async (repo: Repository, customerId: string) => t(sessionLang((await repo.getSession(customerId))?.language));

export async function createReservation(repo: Repository, messaging: MessagingProvider, input: { searchId: string; customerId: string; pharmacyId: string }, now = Date.now(), log: (error: unknown, message: string) => void = () => {}) {
  const [search, pharmacy] = await Promise.all([repo.getSearch(input.searchId), repo.getPharmacy(input.pharmacyId)]);
  if (!search) throw Object.assign(new Error('Search not found'), { statusCode: 404 });
  const stock = pharmacy ? await repo.findInventory([input.pharmacyId], search.items.flatMap(x => x.medicineId ? [x.medicineId] : [])) : [];
  if (!pharmacy || !search.items.some(i => i.medicineId && stock.some(s => s.medicineId === i.medicineId && s.status === 'IN_STOCK' && now-s.lastConfirmedAt <= settings.inventoryFreshMs))) throw Object.assign(new Error('Inventory no longer available at this pharmacy'), { statusCode: 409 });
  // The insert itself enforces one PENDING reservation per search; a refused insert is retried only for an id collision.
  // shortcut: 6-digit ids (easy to type on WhatsApp) collide more as volume grows; widen when total reservations near ~100k.
  let reservation: Reservation | undefined;
  for (let attempt = 0; !reservation && attempt < 5; attempt++) {
    const candidate: Reservation = { ...input, id: `MED-${randomInt(0, 1_000_000).toString().padStart(6,'0')}`, status: 'PENDING', createdAt: now, expiresAt: now + settings.reservationTtlMs };
    if (await repo.createReservation(candidate)) reservation = candidate;
    else if (await repo.findPendingReservationForSearch(input.searchId, now)) break;
  }
  if (!reservation) throw Object.assign(new Error('Reservation already exists'), { statusCode: 409 });
  const customerPhone = input.customerId.slice(input.customerId.indexOf(':') + 1);
  const requested = search.items.map(x => x.rawInput).join(', ');
  let notified = false;
  try { await messaging.sendInteractiveMessage(pharmacy.phoneNumber, `Reservation ${reservation.id}: ${requested}. Reply YES or NO.`, [`YES ${reservation.id}`, `NO ${reservation.id}`]); notified = true; }
  catch (error) { log(error, 'Pharmacy interactive notification failed'); if (messaging.placeVoiceCall) { try { await messaging.placeVoiceCall(pharmacy.phoneNumber, `Reservation ${reservation.id} for ${requested}. Please confirm or decline.`); notified = true; } catch (voiceError) { log(voiceError, 'Pharmacy voice fallback failed'); } } }
  // The pharmacy never heard of it: cancel so the customer can pick another shop now instead of waiting out the TTL.
  if (!notified) {
    await repo.transitionReservation(reservation.id, 'PENDING', 'CANCELLED');
    throw Object.assign(new Error(PHARMACY_UNREACHABLE), { statusCode: 409 });
  }
  return { reservation, pharmacy, customerPhone, search };
}

export async function respondToReservation(repo: Repository, messaging: MessagingProvider, reservationId: string, response: 'CONFIRMED'|'CANNOT_FULFILL', now = Date.now(), log: (error: unknown, message: string) => void = () => {}) {
  const reservation = await repo.getReservation(reservationId);
  if (!reservation) throw Object.assign(new Error('Reservation not found'), { statusCode: 404 });
  if (!await repo.transitionReservation(reservation.id, 'PENDING', response === 'CONFIRMED' ? 'CONFIRMED' : 'CANCELLED', now)) throw Object.assign(new Error('Reservation is no longer pending'), { statusCode: 409 });
  const [search, pharmacy, session] = await Promise.all([
    repo.getSearch(reservation.searchId),
    repo.getPharmacy(reservation.pharmacyId),
    repo.getSession(reservation.customerId),
  ]);
  const phone = reservation.customerId.slice(reservation.customerId.indexOf(':') + 1);
  // The transition is committed: a throw here would make the provider retry into "no longer pending" and the customer would never hear.
  // shortcut: a failed customer notice is logged, not retried; add an outbox if these show up in logs.
  try {
    const m = t(sessionLang(session?.language));
    if (response === 'CONFIRMED' && pharmacy && search) {
      const ids = [...new Set(search.items.flatMap(i => i.medicineId ? [i.medicineId] : []))];
      const needsRx = prescriptionsEnabled(messaging) && await repo.hasPrescriptionRequired(ids);
      const confirmed = m.confirmed(pharmacy.name, pharmacy.address ?? '', pharmacy.phoneNumber, `https://maps.google.com/?q=${pharmacy.latitude},${pharmacy.longitude}`);
      await messaging.sendText(phone, needsRx ? `${confirmed}
${m.sendPrescription}` : confirmed);
    }
    else await messaging.sendText(phone, m.cannotFulfil(pharmacy?.name ?? 'The pharmacy'));
  } catch (error) { log(error, `customer notice for ${reservation.id} failed`); }
  return { ...reservation, status: response === 'CONFIRMED' ? 'CONFIRMED' as const : 'CANCELLED' as const };
}

export async function expireReservations(repo: Repository, messaging: MessagingProvider, now = Date.now(), log: (error: unknown, message: string) => void = () => {}) {
  const expired = await repo.expireReservations(now);
  if (!expired.length) return expired;
  const pharmacyCache = new Map<string, Promise<Awaited<ReturnType<Repository['getPharmacy']>>>>();
  const getPharmacy = (id: string) => {
    let p = pharmacyCache.get(id);
    if (!p) {
      p = repo.getPharmacy(id);
      pharmacyCache.set(id, p);
    }
    return p;
  };
  // One failed send must not drop the rest. shortcut: a failed notice is logged, not retried; add an outbox if these show up in logs.
  for (const reservation of expired) {
    try {
      const phone = reservation.customerId.slice(reservation.customerId.indexOf(':') + 1);
      const [pharmacy, m] = await Promise.all([getPharmacy(reservation.pharmacyId), customerMessages(repo, reservation.customerId)]);
      await messaging.sendText(phone, m.noResponse(pharmacy?.name ?? 'The pharmacy'));
    }
    catch (error) { log(error, `expiry notice for ${reservation.id} failed`); }
  }
  return expired;
}
