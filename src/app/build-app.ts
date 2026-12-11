import Fastify, {type FastifyReply, type FastifyRequest} from 'fastify';
import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rateLimit from '@fastify/rate-limit';
import {z} from 'zod';
import {normalizeMedicine} from '../modules/core/domain.js';
import type {Repository} from '../modules/core/repository.js';
import {MemoryRepository} from '../modules/core/memory-repository.js';
import {runSearch} from '../modules/search/service.js';
import {createMedicineMatcher} from '../modules/search/match.js';
import {parseStock} from '../modules/inventory/stock.js';
import {createReservation, expireReservations, respondToReservation} from '../modules/reservations/service.js';
import {handleInbound, type Inbound} from '../modules/whatsapp/conversation.js';
import {SarvamSpeechProvider, type SpeechProvider} from '../infrastructure/speech/speech.js';
import {MediaTooLargeError, MockMessagingProvider, WhatsAppCloudProvider, DialMessagingProvider, type MessagingProvider} from '../infrastructure/messaging/providers.js';
import {verifiedDialSignature, verifyMetaSignature} from '../infrastructure/messaging/signatures.js';
import {env} from '../config/env.js';
import {errorBody, type ErrorCode} from '../common/errors.js';

declare module 'fastify' {
  interface FastifyRequest { rawBody?: string }
}

export interface BuildAppOptions {
  messaging?: MessagingProvider;
  repository?: Repository;
  speech?: SpeechProvider;
}

const defaultMessaging = (): MessagingProvider => {
  if (env.WHATSAPP_PROVIDER === 'cloud' && env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) return new WhatsAppCloudProvider(env.WHATSAPP_ACCESS_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID);
  if (env.WHATSAPP_PROVIDER === 'dial' && env.DIAL_API_KEY) return new DialMessagingProvider(env.DIAL_API_KEY, env.DIAL_PHONE_NUMBER, env.DIAL_BASE_URL);
  return new MockMessagingProvider();
};

const statusCode: Record<number, ErrorCode> = {400: 'VALIDATION_ERROR', 401: 'UNAUTHORIZED', 404: 'NOT_FOUND', 409: 'CONFLICT', 429: 'RATE_LIMITED'};
const fail = (reply: FastifyReply, status: number, message: string) => reply.code(status).send(errorBody(statusCode[status] ?? 'VALIDATION_ERROR', message));
const sameSecret = (given: string, expected: string) => {
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};
const header = (req: FastifyRequest, name: string) => {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
};
// Allow unsigned fixtures only in the test environment.
const unsignedAllowed = () => env.NODE_ENV === 'test';
const phone = (value: string) => `+${value.replace(/\D/g, '')}`;

const idParams = z.object({id: z.string().min(1)});
const pharmacyFields = z.object({
  name: z.string().min(1).max(120),
  // Must include the country code: Meta sends senders as full international digits, so a bare local number never matches.
  phoneNumber: z.string().regex(/^\+?[1-9][\d\s-]{7,19}$/).refine(v => /^\d{11,15}$/.test(v.replace(/\D/g, '')), 'Include the country code, e.g. +91 98300 12345'),
  address: z.string().max(300).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  searchRadiusKm: z.number().positive().max(25).optional(),
  plan: z.enum(['basic', 'pro']).optional(),
});

// Meta Cloud webhook shape (only the fields we read). Unknown message types still arrive with id/from.
const metaMessage = z.object({
  id: z.string(),
  from: z.string(),
  type: z.string(),
  text: z.object({body: z.string()}).optional(),
  location: z.object({latitude: z.coerce.number(), longitude: z.coerce.number()}).optional(),
  interactive: z.object({button_reply: z.object({id: z.string()}).optional(), list_reply: z.object({id: z.string()}).optional()}).optional(),
  button: z.object({payload: z.string().optional(), text: z.string().optional()}).optional(),
  audio: z.object({id: z.string()}).optional(),
  image: z.object({id: z.string()}).optional(),
});
const metaBody = z.object({entry: z.array(z.object({changes: z.array(z.object({value: z.object({messages: z.array(z.unknown()).optional()}).passthrough()}))})).default([])}).passthrough();

const dialBody = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  data: z.object({from: z.string().optional(), body: z.string().optional()}).passthrough().optional(),
}).passthrough();

const searchBody = z.object({
  customerId: z.string().min(1).max(100),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  medicines: z.array(z.string().min(1)).min(1).max(10),
}).strict();
const reservationBody = z.object({searchId: z.string().min(1), customerId: z.string().min(1), pharmacyId: z.string().min(1)}).strict();
const respondBody = z.object({status: z.enum(['CONFIRMED', 'CANNOT_FULFILL'])});
const leadsQuery = z.object({since: z.coerce.number().int().nonnegative().optional(), until: z.coerce.number().int().nonnegative().optional()});
const pharmacyPatchBody = pharmacyFields.extend({active: z.boolean(), subscriptionActiveUntil: z.number().int().nonnegative()}).partial().strict();
const medicineBody = z.object({
  brandName: z.string().min(1).max(100),
  genericName: z.string().max(100).optional(),
  strength: z.string().max(30).optional(),
  aliases: z.array(z.string().min(1).max(100)).max(20).default([]),
  requiresPrescription: z.boolean().default(false),
}).strict();
const inventoryBody = z.object({
  medicineId: z.string().min(1),
  status: z.enum(['IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN']),
  quantity: z.number().int().nonnegative().optional(),
}).strict();

export function buildApp(options: BuildAppOptions = {}) {
  const repository = options.repository ?? new MemoryRepository();
  const messaging = options.messaging ?? defaultMessaging();
  // Log the route pattern instead of a URL that can contain secrets or tokens.
  const logger = env.NODE_ENV !== 'test' && {serializers: {req: (req: FastifyRequest) => ({
    method: req.method, route: req.routeOptions?.url, remoteAddress: req.ip,
  })}};
  const app = Fastify({logger, bodyLimit: 1024 * 1024, trustProxy: env.TRUST_PROXY});
  const log = (error: unknown, message: string) => app.log.error({err: error}, message);
  const speech = options.speech ?? (env.SARVAM_API_KEY ? new SarvamSpeechProvider(env.SARVAM_API_KEY) : undefined);
  const deps = {repository, messaging, speech, log};

  // Keep the exact bytes: webhook HMACs are computed over the raw body.
  app.addContentTypeParser('application/json', {parseAs: 'string'}, (req, body, done) => {
    req.rawBody = String(body);
    try { done(null, req.rawBody ? JSON.parse(req.rawBody) : {}); }
    catch (error) { done(Object.assign(error instanceof Error ? error : new Error('Invalid JSON'), {statusCode: 400}), undefined); }
  });
  // The prescription "View" form posts no data we read; accept the type so the browser's POST is not rejected.
  app.addContentTypeParser('application/x-www-form-urlencoded', {parseAs: 'string', bodyLimit: 1024}, (_req, _body, done) => done(null, {}));
  app.addContentTypeParser('text/csv', {parseAs: 'string'}, (_req, body, done) => done(null, String(body)));
  app.setErrorHandler((error: {statusCode?: number; code?: string; message: string}, _req, reply) => {
    // 23505 = Postgres unique violation: a check-then-insert race lost; answer 409 and keep the row values (phone numbers) out of error logs.
    if (error.code === '23505') return fail(reply, 409, 'Already exists');
    const status = error.statusCode ?? 500;
    if (status >= 500) { log(error, 'request failed'); return reply.code(500).send({error: {code: 'INTERNAL', message: 'Internal error'}}); }
    return fail(reply, status, error.message);
  });

  const adminAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!env.ADMIN_API_KEY && env.NODE_ENV === 'test') return;
    const given = header(req, 'x-admin-key');
    if (!env.ADMIN_API_KEY || !given || !sameSecret(given, env.ADMIN_API_KEY)) return fail(reply, 401, 'Unauthorized');
  };

  // Per client IP; behind a load balancer set TRUST_PROXY=true or every user shares the proxy's IP.
  // shortcut: counters live in process memory, so the limit is per instance; pass a Redis store when running several replicas.
  app.register(rateLimit, {max: 300, timeWindow: '1 minute'});
  app.register(cors);
  app.register(helmet);
  app.register(swagger, {openapi: {info: {title: 'HealthOS Medicine Finder API', version: '0.2.0'}}});
  app.register(swaggerUi, {routePrefix: '/docs'});

  // Routes go in a child plugin so they are declared after rate-limit has loaded; its per-route hooks only attach to routes added later.
  app.register(async app => {
    const unlimited = {config: {rateLimit: false}} as const;
    app.get('/health', unlimited, async () => ({status: 'ok'}));
    app.get('/ready', unlimited, async () => { await repository.getPharmacy('__ready__'); return {status: 'ready'}; });

    // --- WhatsApp Cloud ---
    app.get('/webhooks/whatsapp', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      if (!env.WHATSAPP_VERIFY_TOKEN || (q['hub.mode'] !== undefined && q['hub.mode'] !== 'subscribe') || q['hub.verify_token'] !== env.WHATSAPP_VERIFY_TOKEN) return reply.code(403).send('forbidden');
      return reply.type('text/plain').send(q['hub.challenge'] ?? '');
    });

    app.post('/webhooks/whatsapp', unlimited, async (req, reply) => {
      const valid = env.WHATSAPP_APP_SECRET ? verifyMetaSignature(req.rawBody, header(req, 'x-hub-signature-256'), env.WHATSAPP_APP_SECRET) : unsignedAllowed();
      if (!valid) return reply.code(401).send(errorBody('INVALID_SIGNATURE', 'Invalid webhook signature'));
      const body = metaBody.safeParse(req.body);
      if (!body.success) return reply.send({received: true, ignored: true});
      const messages = body.data.entry.flatMap(e => e.changes.flatMap(c => c.value.messages ?? []));
      let result: Record<string, unknown> = {};
      let failed = false, inFlight = false;
      // Status callbacks (delivered/read) carry no messages and are acknowledged as-is.
      // Each message is handled on its own, so one that keeps failing does not block the rest of the batch; handled ones dedupe on retry.
      for (const raw of messages) {
        const m = metaMessage.safeParse(raw);
        if (!m.success) { app.log.warn({issues: m.error.issues.length}, 'skipped unparseable WhatsApp message'); continue; }
        const msg = m.data;
        const text = msg.text?.body ?? msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id ?? msg.button?.payload ?? msg.button?.text;
        const inbound: Inbound = {channel: 'wa', from: msg.from, messageId: msg.id, text, location: msg.location, audio: msg.audio, image: msg.image};
        try {
          const r = await handleInbound(deps, inbound);
          if (r.inFlight) inFlight = true; else result = r;
        } catch (error) { log(error, 'WhatsApp message failed'); failed = true; }
      }
      // Not 200, so Meta redelivers: a failed message is retried, an in-flight one is re-checked after the other delivery finishes.
      if (failed) return reply.code(500).send({error: {code: 'INTERNAL', message: 'Internal error'}});
      if (inFlight) return reply.code(503).send({received: false, inFlight: true});
      return reply.send({received: true, ...result});
    });

    // --- Dial ---
    app.post('/webhooks/dial', unlimited, async (req, reply) => {
      const signature = env.DIAL_WEBHOOK_SECRET
        ? verifiedDialSignature(req.rawBody, header(req, 'x-dial-signature'), header(req, 'x-dial-timestamp'), env.DIAL_WEBHOOK_SECRET)
        : undefined;
      const valid = env.DIAL_WEBHOOK_SECRET ? Boolean(signature) : unsignedAllowed();
      if (!valid) return reply.code(401).send(errorBody('INVALID_SIGNATURE', 'Invalid Dial webhook signature'));
      const parsed = dialBody.safeParse(req.body);
      if (!parsed.success) return reply.send({received: true, ignored: true});
      const body = parsed.data;
      if (body.type === 'webhook.ping') return reply.send({received: true, ping: 'pong'});
      if (body.type !== 'message.received') return reply.send({received: true, ignored: true});
      // Only trust identities covered by the signature on authenticated deliveries.
      const eventId = body.id || (signature
        ? `dial-hmac:${createHash('sha256').update(signature).digest('hex')}`
        : header(req, 'x-dial-event-id') ?? '');
      if (!eventId) app.log.warn('Dial message without an event id; handled without dedupe');
      const from = body.data?.from?.trim() ?? '';
      const text = body.data?.body?.trim() ?? '';
      if (!from || !text) return reply.send({received: true, skipped: true});
      const result = await handleInbound(deps, {channel: 'dial', from, messageId: eventId, text});
      if (result.inFlight) return reply.code(503).send({received: false, inFlight: true});
      return reply.send({received: true, ...result});
    });

    // --- One-time prescription view (link sent to the confirmed pharmacy) ---
    // GET only shows a button, so link previews and scanners that fetch URLs do not burn the single view; the POST does.
    const rxParams = z.object({token: z.string().regex(/^[A-Za-z0-9_-]{43}$/)});
    const rxHeaders = {'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer'};
    const rxLink = async (req: FastifyRequest) => {
      const p = rxParams.safeParse(req.params);
      if (!p.success) return undefined;
      const tokenHash = createHash('sha256').update(p.data.token).digest('hex');
      const link = await repository.getPrescriptionLink(tokenHash, Date.now());
      return link && {link, tokenHash};
    };
    const rxGone = (reply: FastifyReply) => reply.code(410).headers(rxHeaders).type('text/plain').send('This prescription link has expired or was already opened.');
    const rxLimit = {config: {rateLimit: {max: 20, timeWindow: '1 minute'}}};
    app.get('/rx/:token', rxLimit, async (req, reply) => {
      const found = await rxLink(req);
      if (!found) return rxGone(reply);
      return reply.headers(rxHeaders).type('text/html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prescription</title><body style="font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem"><h1>Prescription for ${found.link.reservationId}</h1><p>This prescription opens <b>once</b>. Open it only when you are ready to check it. Always check the original at pickup.</p><form method="post"><button style="font-size:1.2rem;padding:.6rem 1.2rem">View prescription</button></form></body>`);
    });
    app.post('/rx/:token', rxLimit, async (req, reply) => {
      const found = await rxLink(req);
      if (!found || !messaging.downloadMedia) return rxGone(reply);
      let media;
      try { media = await messaging.downloadMedia(found.link.mediaId, 10 * 1024 * 1024); }
      catch (error) {
        if (error instanceof MediaTooLargeError) return rxGone(reply);
        throw error;
      }
      // Raster images only: an SVG or HTML "image" could run script on this origin.
      const type = /^image\/(jpeg|png|webp)$/.exec(media.mimeType.split(';')[0].trim().toLowerCase())?.[0];
      if (!type) return rxGone(reply);
      // Consumed after the download succeeds, so a WhatsApp hiccup does not burn the link; only one concurrent viewer wins.
      if (!await repository.consumePrescriptionLink(found.tokenHash, Date.now())) return rxGone(reply);
      return reply.headers({...rxHeaders, 'content-disposition': 'inline'}).type(type).send(Buffer.from(await media.body.arrayBuffer()));
    });

    // --- Public search API (contract: {customerId, latitude, longitude, medicines[]} -> {searchId, results}) ---
    app.post('/searches', {config: {rateLimit: {max: 60, timeWindow: '1 minute'}}}, async (req, reply) => {
      // Check collection size before the validator visits individual items.
      const medicines = (req.body as {medicines?: unknown} | null)?.medicines;
      if (Array.isArray(medicines) && medicines.length > 10) return fail(reply, 400, 'Invalid request');
      const p = searchBody.safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Invalid request');
      return reply.send(await runSearch(repository, p.data));
    });

    // Reservations trigger outbound WhatsApp messages to pharmacies, so the HTTP entry is server-to-server (admin key).
    app.post('/reservations', {preHandler: adminAuth}, async (req, reply) => {
      const p = reservationBody.safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Invalid request');
      const {reservation} = await createReservation(repository, messaging, p.data, Date.now(), log);
      return reply.code(201).send(reservation);
    });

    app.post('/pharmacy-requests/:id/respond', {preHandler: adminAuth}, async (req, reply) => {
      const p = respondBody.safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Use CONFIRMED or CANNOT_FULFILL');
      const {id} = idParams.parse(req.params);
      return reply.send(await respondToReservation(repository, messaging, id, p.data.status, Date.now(), log));
    });

    // --- Admin ---
    app.get('/admin/analytics/overview', {preHandler: adminAuth}, async () => repository.overview());
    app.get('/admin/analytics/leads', {preHandler: adminAuth}, async (req, reply) => {
      const q = leadsQuery.safeParse(req.query);
      if (!q.success) return fail(reply, 400, 'since and until must be epoch ms');
      return repository.pharmacyLeads(q.data.since ?? Date.now() - 30 * 86_400_000, q.data.until);
    });

    app.get('/admin/pharmacies', {preHandler: adminAuth}, async () => repository.listPharmacies());
    app.post('/admin/pharmacies', {preHandler: adminAuth}, async (req, reply) => {
      const p = pharmacyFields.strict().safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Invalid payload');
      const phoneNumber = phone(p.data.phoneNumber);
      if (await repository.findPharmacyByPhone(phoneNumber)) return fail(reply, 409, 'Phone number already registered');
      // New pharmacies start on a free trial so they appear in search immediately.
      const pharmacy = {id: randomUUID(), ...p.data, phoneNumber, searchRadiusKm: p.data.searchRadiusKm ?? 2, plan: p.data.plan ?? 'basic', active: true, subscriptionActiveUntil: Date.now() + env.TRIAL_DAYS * 86_400_000};
      await repository.createPharmacy(pharmacy);
      return reply.code(201).send(pharmacy);
    });
    app.patch('/admin/pharmacies/:id', {preHandler: adminAuth}, async (req, reply) => {
      const p = pharmacyPatchBody.safeParse(req.body);
      if (!p.success || Object.keys(p.data).length === 0) return fail(reply, 400, 'Invalid payload');
      const {id} = idParams.parse(req.params);
      const patch = p.data.phoneNumber ? {...p.data, phoneNumber: phone(p.data.phoneNumber)} : p.data;
      const updated = await repository.updatePharmacy(id, patch);
      return updated ? reply.send(updated) : fail(reply, 404, 'Pharmacy not found');
    });

    app.get('/admin/medicines', {preHandler: adminAuth}, async () => repository.listMedicines());
    app.post('/admin/medicines', {preHandler: adminAuth}, async (req, reply) => {
      const p = medicineBody.safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Invalid payload');
      const normalizedName = normalizeMedicine(p.data.brandName);
      if (await repository.getMedicineByNormalizedName(normalizedName)) return fail(reply, 409, 'Medicine already exists');
      const medicine = {id: randomUUID(), ...p.data, normalizedName, active: true};
      await repository.createMedicine(medicine);
      return reply.code(201).send(medicine);
    });

    app.get('/pharmacies/:id/inventory', {preHandler: adminAuth}, async req => repository.listInventory(idParams.parse(req.params).id));
    app.post('/pharmacies/:id/inventory', {preHandler: adminAuth}, async (req, reply) => {
      const p = inventoryBody.safeParse(req.body);
      if (!p.success) return fail(reply, 400, 'Invalid inventory payload');
      const {id: pharmacyId} = idParams.parse(req.params);
      const [pharmacy, medicine] = await Promise.all([repository.getPharmacy(pharmacyId), repository.getMedicine(p.data.medicineId)]);
      if (!pharmacy) return fail(reply, 404, 'Pharmacy not found');
      if (!medicine) return fail(reply, 404, 'Medicine not found');
      return reply.send(await repository.upsertInventory({pharmacyId, ...p.data, lastConfirmedAt: Date.now()}));
    });

    // Bulk stock from a shop's billing software export: one "medicine,stock" row per line, stock = YES | NO | quantity.
    // shortcut: plain comma split, no quoted fields; switch to a CSV parser if shops send names containing commas.
    app.post('/pharmacies/:id/inventory/import', {preHandler: adminAuth}, async (req, reply) => {
      if (typeof req.body !== 'string') return fail(reply, 400, 'Send text/csv');
      const {id: pharmacyId} = idParams.parse(req.params);
      const rows = req.body.split(/\r?\n/).map((line, i) => ({line: i + 1, cells: line.split(',').map(c => c.trim())})).filter(r => r.cells.some(Boolean));
      if (rows.length > 5000) return fail(reply, 400, 'At most 5000 rows per upload');
      const [pharmacy, catalog] = await Promise.all([repository.getPharmacy(pharmacyId), repository.listMedicines()]);
      if (!pharmacy) return fail(reply, 404, 'Pharmacy not found');
      const matcher = createMedicineMatcher(catalog);
      const now = Date.now();
      const toUpsert: {pharmacyId: string; medicineId: string; status: 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN'; quantity?: number; lastConfirmedAt: number}[] = [];
      const rejected: {line: number; reason: string}[] = [];
      for (const {line, cells: [name = '', value = '']} of rows) {
        if (line === 1 && /^(medicine|name)$/i.test(name)) continue;
        const stock = parseStock(value);
        const medicine = name ? matcher.match(name) : undefined;
        if (!stock) { rejected.push({line, reason: 'stock must be YES, NO or a quantity'}); continue; }
        if (!medicine) { rejected.push({line, reason: `medicine not recognised: ${name.slice(0, 60)}`}); continue; }
        toUpsert.push({pharmacyId, medicineId: medicine.id, ...stock, lastConfirmedAt: now});
      }
      if (toUpsert.length) await repository.upsertInventoryBatch(toUpsert);
      return reply.send({updated: toUpsert.length, rejected});
    });

  });

  // Expire unanswered reservations (telling the customer to pick another pharmacy) and drop stale dedupe ids and sessions.
  let sweeping = false;
  const sweeper = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    const now = Date.now();
    Promise.all([
      expireReservations(repository, messaging, now, log).catch(error => log(error, 'reservation expiry sweep failed')),
      repository.pruneEphemeral(now).catch(error => log(error, 'ephemeral prune failed')),
    ]).finally(() => { sweeping = false; });
  }, 30_000);
  sweeper.unref();
  app.addHook('onClose', async () => clearInterval(sweeper));

  return app;
}
