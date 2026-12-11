import {createHash, randomBytes} from 'node:crypto';
import type {Repository} from '../core/repository.js';
import type {CustomerSession, Medicine, Pharmacy} from '../core/domain.js';
import {MediaTooLargeError, type MessagingProvider} from '../../infrastructure/messaging/providers.js';
import type {SpeechProvider} from '../../infrastructure/speech/speech.js';
import {env} from '../../config/env.js';
import {getMedicineMatcher, matchMedicine} from '../search/match.js';
import {parseStock} from '../inventory/stock.js';
import {runSearch} from '../search/service.js';
import {createReservation, PHARMACY_UNREACHABLE, prescriptionsEnabled, respondToReservation} from '../reservations/service.js';
import {detectScript, langFromCode, langFromName, languageMenu, sessionLang, t, type Messages} from './i18n.js';

// Channel-agnostic inbound message. `text` also carries button-reply ids (e.g. "YES MED-123456").
export type Inbound = {channel: 'wa' | 'dial'; from: string; messageId: string; text?: string; location?: {latitude: number; longitude: number}; audio?: {id: string}; image?: {id: string}};
export type ConversationDeps = {repository: Repository; messaging: MessagingProvider; speech?: SpeechProvider; log?: (error: unknown, message: string) => void};
export type InboundResult = {deduplicated?: true; inFlight?: true; optedOut?: true; searchId?: string};

const statusOf = (error: unknown) => (typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined);
// Business errors (404/409) become a reply to the user; anything else propagates so the webhook returns 500 and the provider retries.
const userFacing = (error: unknown) => (statusOf(error) === 404 || statusOf(error) === 409) && error instanceof Error ? error.message : undefined;

const PHARMACY_HELP = 'Commands: YES [MED-id], NO [MED-id], STOCK <medicine> YES|NO|<qty>, REPORT, HELP.';
const VOICE_MAX_BYTES = 1024 * 1024; // ~60 s of WhatsApp Opus; longer notes are not a medicine list
export const PRESCRIPTION_LINK_TTL_MS = 2 * 3_600_000;
const DAY = 86_400_000;
const CONFIRM = /^(YES|Y|OK|OKAY|CONFIRM|HAAN|HAN|HA|হ্যাঁ|हाँ|हां)$/i;
// Sentence-like input: a question, or a long line that is not a comma/newline list. Plain lists ("Telma 40, Crocin") never count.
const QUESTION = /\?|\b(what|how|why|when|which|who|where|can|should|is|are|kya|kaise|kyun|kab|kaun|kahan)\b/i;
const sentenceLike = (text: string) => QUESTION.test(text) || (!/[\n,]/.test(text) && text.split(/\s+/).length >= 5);

// Catalog medicines named anywhere in free text ("I need telma 40 and crocin"): longest phrase first, each word used once.
export function extractMedicines(text: string, catalog: Medicine[]): string[] {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 30);
  const matcher = getMedicineMatcher(catalog);
  const found = new Set<string>();
  for (let i = 0; i < words.length;) {
    const maxN = Math.min(3, words.length - i);
    let matched: Medicine | undefined;
    let step = 1;
    for (let n = maxN; n >= 1; n--) {
      const phrase = words.slice(i, i + n);
      let charLen = 0;
      for (const w of phrase) charLen += w.length;
      if (charLen < 3) continue;
      const hit = matcher.match(phrase.join(' '));
      if (hit) {
        matched = hit;
        step = n;
        break;
      }
    }
    if (matched) found.add(matched.brandName);
    i += step;
  }
  return [...found];
}

export async function handleInbound(deps: ConversationDeps, inbound: Inbound): Promise<InboundResult> {
  const {repository: repo} = deps;
  const now = Date.now();
  const {messageId} = inbound;
  // Atomic claim: two concurrent deliveries of one message cannot both be handled.
  const claim = messageId ? await repo.claimMessage(messageId, now) : 'claimed';
  if (claim === 'done') return {deduplicated: true};
  if (claim === 'busy') return {inFlight: true};
  try {
    const result = await respond(deps, inbound, now);
    // Marked only after every send succeeded, so a failed send is retried by the provider instead of being lost.
    if (messageId) await repo.markMessageProcessed(messageId, now);
    return result;
  } catch (error) {
    // The lease frees the claim anyway; releasing just lets an immediate retry through.
    if (messageId) await repo.releaseMessage(messageId).catch(releaseError => deps.log?.(releaseError, 'message claim release failed'));
    throw error;
  }
}

async function respond(deps: ConversationDeps, inbound: Inbound, now: number): Promise<InboundResult> {
  const {repository: repo, messaging} = deps;
  const {from} = inbound;
  const send = (text: string) => messaging.sendText(from, text);
  let text = (inbound.text ?? '').trim();

  // Meta sends `from` as bare digits; pharmacies are stored as +<digits>.
  const normalizedPhone = `+${from.replace(/\D/g, '')}`;
  const pharmacy = await repo.findPharmacyByPhone(normalizedPhone) ?? (from !== normalizedPhone ? await repo.findPharmacyByPhone(from) : undefined);
  if (pharmacy) {
    await handlePharmacy(deps, pharmacy, from, text, now);
    return {};
  }

  const key = `${inbound.channel}:${from}`;
  const session: CustomerSession = await repo.getSession(key) ?? {lastSeen: now};
  session.lastSeen = now;
  let m: Messages = t(sessionLang(session.language));

  if (/^STOP$/i.test(text)) {
    session.optedOut = true;
    await repo.saveSession(key, session);
    await send(m.optedOut);
    return {};
  }
  if (/^START$/i.test(text)) {
    session.optedOut = false;
    await repo.saveSession(key, session);
    await send(m.welcome);
    return {};
  }
  if (session.optedOut) {
    await repo.saveSession(key, session);
    return {optedOut: true};
  }
  if (/^(HI|HELLO|HELP|MENU)$/i.test(text)) {
    await repo.saveSession(key, session);
    await send(m.welcome);
    return {};
  }
  if (/^(LANGUAGE|LANG|BHASHA)$/i.test(text)) {
    await repo.saveSession(key, session);
    await send(m.languageMenu(languageMenu()));
    return {};
  }
  const chosen = langFromName(text);
  if (chosen) {
    session.language = chosen;
    await repo.saveSession(key, session);
    await send(t(chosen).languageSet);
    return {};
  }

  if (inbound.image) return forwardPrescription(deps, inbound.image.id, key, session, m, now);

  if (inbound.audio) {
    if (!deps.speech || !messaging.downloadMedia) {
      await send(m.voiceUnavailable);
      return {};
    }
    let heard: string[] = [];
    const audio = await messaging.downloadMedia(inbound.audio.id, VOICE_MAX_BYTES).catch((error: unknown) => {
      if (error instanceof MediaTooLargeError) return undefined;
      throw error; // WhatsApp hiccup: 500, so Meta redelivers
    });
    try {
      const transcript = audio ? await deps.speech.transcribe(audio.body) : {text: ''};
      // First voice note in a language picks it, unless the customer chose one.
      session.language ??= langFromCode(transcript.languageCode);
      m = t(sessionLang(session.language));
      heard = extractMedicines(transcript.text, await repo.listMedicines());
    } catch (error) {
      // Speech outage: tell the customer to type instead of failing the webhook into retries they never see answered.
      deps.log?.(error, 'speech transcription failed');
      await repo.saveSession(key, session);
      await send(m.voiceUnavailable);
      return {};
    }
    session.pendingVoice = heard.length ? heard.join(', ') : undefined;
    await repo.saveSession(key, session);
    await send(heard.length ? m.heard(session.pendingVoice ?? '') : m.voiceNotUnderstood);
    return {};
  }
  if (session.pendingVoice && CONFIRM.test(text)) {
    text = session.pendingVoice;
  }
  session.pendingVoice = undefined;

  if (!text && !inbound.location) {
    await repo.saveSession(key, session);
    await send(m.unsupported);
    return {};
  }

  // Native script ("টেলমা ৪০"): transliterate to Latin so the catalog matcher can read it, and adopt that language.
  const script = detectScript(text);
  if (script) {
    // Transliteration outage: keep the original text; the search then reports it as not recognised.
    const romanized = await deps.speech?.romanize(text).catch((error: unknown) => { deps.log?.(error, 'transliteration failed'); return undefined; });
    if (romanized) text = romanized.text.trim();
    session.language ??= langFromCode(romanized?.languageCode) ?? script;
    m = t(sessionLang(session.language));
  }

  // Location: native pin or typed "lat, lng".
  let location = inbound.location;
  const coords = text.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coords) location = {latitude: Number(coords[1]), longitude: Number(coords[2])};
  if (location) {
    const {latitude, longitude} = location;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      await send(m.invalidLocation);
      return {};
    }
    session.latitude = latitude;
    session.longitude = longitude;
  }

  // "1"/"2"/"3" reserves from the latest result list.
  const selection = text.match(/^[1-3]$/);
  if (selection && session.lastSearchId) {
    await repo.saveSession(key, session);
    const search = await repo.getSearch(session.lastSearchId);
    const pharmacyId = search?.resultPharmacyIds[Number(selection[0]) - 1];
    if (!search || !pharmacyId) {
      await send(m.notInResults);
      return {};
    }
    try {
      await createReservation(repo, messaging, {searchId: search.id, customerId: key, pharmacyId}, now, deps.log);
    } catch (error) {
      const message = userFacing(error);
      if (!message) throw error;
      await send(message === 'Reservation already exists' ? m.pendingExists : message === PHARMACY_UNREACHABLE ? m.unreachable : m.outOfStock);
      return {};
    }
    await send(m.requestSent);
    return {};
  }

  // Guardrail: this bot finds medicines and nothing else. Questions and chat with no catalog medicine get the boundary reply.
  let typed = location ? undefined : text.split(/[\n,]/).map(x => x.trim()).filter(Boolean).slice(0, 10);
  if (!location && sentenceLike(text)) {
    typed = extractMedicines(text, await repo.listMedicines());
    if (!typed.length) {
      await repo.saveSession(key, session);
      await send(m.outOfScope);
      return {};
    }
  }

  const medicineText = location ? session.pendingMedicineText : typed?.join(', ');
  if (session.latitude === undefined || session.longitude === undefined) {
    session.pendingMedicineText = medicineText;
    await repo.saveSession(key, session);
    await messaging.requestLocation(from, m.askLocation);
    return {};
  }
  if (!medicineText) {
    await repo.saveSession(key, session);
    await send(m.locationReceived);
    return {};
  }

  const medicines = medicineText.split(/[\n,]/).map(x => x.trim()).filter(Boolean).slice(0, 10);
  const result = await runSearch(repo, {customerId: key, latitude: session.latitude, longitude: session.longitude, medicines}, now);
  const top = result.results.filter(x => x.matched > 0).slice(0, 3);
  const ago = (at?: number) => {
    const minutes = at === undefined ? 0 : Math.floor((now - at) / 60_000);
    return minutes < 1 ? m.justNow : m.minutesAgo(minutes);
  };
  const lines = top.map((x, i) => `${m.resultLine(i + 1, x.pharmacy.name, x.distanceKm.toFixed(1), x.matched, x.total, ago(x.stockConfirmedAt))}\n${x.pharmacy.phoneNumber} https://maps.google.com/?q=${x.pharmacy.latitude},${x.pharmacy.longitude}`);
  const notRecognised = result.unmatched.length ? m.notRecognised(result.unmatched.join(', ')) : '';
  const prescription = result.prescriptionRequired.length ? m.carryPrescription(result.prescriptionRequired.join(', ')) : '';
  // Customers who never picked a language learn once that they can.
  const hint = session.language || session.lastSearchId ? '' : m.languageHint;
  const body = top.length
    ? [...lines, notRecognised, prescription, m.replyToReserve, hint].filter(Boolean).join('\n')
    : [notRecognised, m.noResults, hint].filter(Boolean).join('\n');
  try {
    await send(body);
  } catch (error) {
    // Undo the search so the provider's retry does not create a duplicate.
    await repo.deleteSearch(result.searchId);
    throw error;
  }
  session.lastSearchId = result.searchId;
  session.pendingMedicineText = undefined;
  await repo.saveSession(key, session);
  return {searchId: result.searchId};
}

// Prescription photo for a confirmed reservation: the pharmacy gets a link that shows it once, then dies.
// We never store the image; /rx/:token fetches it from WhatsApp on that single view.
async function forwardPrescription(deps: ConversationDeps, mediaId: string, key: string, session: CustomerSession, m: Messages, now: number): Promise<InboundResult> {
  const {repository: repo, messaging} = deps;
  const send = (text: string) => messaging.sendText(key.slice(key.indexOf(':') + 1), text);
  await repo.saveSession(key, session);
  if (!prescriptionsEnabled(messaging)) { await send(m.unsupported); return {}; }
  const reservation = session.lastSearchId ? await repo.findConfirmedReservationForSearch(session.lastSearchId) : undefined;
  const pharmacy = reservation?.customerId === key ? await repo.getPharmacy(reservation.pharmacyId) : undefined;
  if (!reservation || !pharmacy) { await send(m.noConfirmedReservation); return {}; }
  const token = randomBytes(32).toString('base64url');
  await repo.createPrescriptionLink({tokenHash: createHash('sha256').update(token).digest('hex'), reservationId: reservation.id, mediaId, expiresAt: now + PRESCRIPTION_LINK_TTL_MS});
  await messaging.sendText(pharmacy.phoneNumber, `Prescription for ${reservation.id} (opens once, expires in 2 hours; check the original at pickup):
${env.PUBLIC_BASE_URL}/rx/${token}`);
  await send(m.prescriptionSent);
  return {};
}

async function handlePharmacy(deps: ConversationDeps, pharmacy: Pharmacy, from: string, text: string, now: number) {
  const {repository: repo, messaging} = deps;
  const send = (body: string) => messaging.sendText(from, body);

  const reply = text.match(/^(YES|NO)(?:\s+(MED-\d+))?$/i);
  if (reply) {
    const reservation = reply[2] ? await repo.getReservation(reply[2].toUpperCase()) : await repo.findLatestPendingReservationForPharmacy(pharmacy.id, now);
    // Never let one pharmacy answer another pharmacy's reservation.
    if (!reservation || reservation.pharmacyId !== pharmacy.id) return send('No pending reservation found.');
    const confirmed = reply[1].toUpperCase() === 'YES';
    try {
      await respondToReservation(repo, messaging, reservation.id, confirmed ? 'CONFIRMED' : 'CANNOT_FULFILL', now, deps.log);
    } catch (error) {
      if (!userFacing(error)) throw error;
      return send(`Reservation ${reservation.id} is no longer pending (expired or already answered).`);
    }
    return send(confirmed ? `Confirmed ${reservation.id}. The customer has your address and phone number. They pay at your counter.` : `Declined ${reservation.id}. The customer has been told.`);
  }

  const stock = text.match(/^STOCK\s+(.+?)\s+(\S+)$/i);
  const parsed = stock && parseStock(stock[2]);
  if (stock && parsed) {
    const medicine = matchMedicine(stock[1], await repo.listMedicines());
    if (!medicine) return send('Medicine not recognised. Try the brand or generic name, or HELP.');
    const {status, quantity} = parsed;
    await repo.upsertInventory({pharmacyId: pharmacy.id, medicineId: medicine.id, status, quantity, lastConfirmedAt: now});
    return send(`Stock updated: ${medicine.brandName} ${status === 'OUT_OF_STOCK' ? 'out of stock' : quantity === undefined ? 'in stock' : `quantity ${quantity}`}.`);
  }

  if (/^REPORT$/i.test(text)) {
    if (pharmacy.plan !== 'pro') return send('Reports are part of the HealthOS Pro plan: your leads, confirmations and the medicines people nearby search for that you do not stock. Contact HealthOS to upgrade.');
    const since = now - 30 * DAY;
    const [leads, demand] = await Promise.all([repo.pharmacyLeads(since), repo.demandNear(pharmacy.id, since, 5)]);
    const mine = leads.find(l => l.pharmacyId === pharmacy.id);
    const missed = demand.length ? demand.map(d => `${d.brandName} (${d.customers})`).join(', ') : 'none';
    return send(`Last 30 days: ${mine?.reservations ?? 0} reservation requests, ${mine?.confirmed ?? 0} confirmed.\nSearched nearby, not in stock with you (customers): ${missed}.`);
  }

  return send(/^HELP$/i.test(text) ? PHARMACY_HELP : `Please reply YES or NO to a reservation, or STOCK <medicine> YES|NO|<qty>. ${PHARMACY_HELP}`);
}
