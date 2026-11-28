import { createHmac, randomInt } from 'node:crypto';

// Black-box smoke test of a running deployment over HTTP. Exits 1 if any check fails.
// SMOKE_URL=http://localhost:3000 ADMIN_API_KEY=... [WHATSAPP_APP_SECRET=...] [WHATSAPP_VERIFY_TOKEN=...] npx tsx scripts/smoke.ts
const base = process.env.SMOKE_URL ?? 'http://localhost:3000';
const adminKey = process.env.ADMIN_API_KEY ?? '';
const appSecret = process.env.WHATSAPP_APP_SECRET ?? '';
const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN ?? 'change-me';

type Res = { status: number; body: unknown; headers: Headers };
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); };

async function call(method: string, path: string, opts: { body?: unknown; raw?: string; type?: string; admin?: boolean | string; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...opts.headers };
  const raw = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (raw !== undefined) headers['content-type'] = opts.type ?? 'application/json';
  if (opts.admin) headers['x-admin-key'] = typeof opts.admin === 'string' ? opts.admin : adminKey;
  const res = await fetch(base + path, { method, headers, body: raw });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* non-JSON bodies (docs, challenge) stay text */ }
  return { status: res.status, body, headers: res.headers };
}
const field = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((v, k) => (typeof v === 'object' && v !== null ? (v as Record<string | number, unknown>)[k] : undefined), value);

let seq = 0;
const runId = Date.now();
const wa = (from: string, message: Record<string, unknown>, id = `wamid.smoke.${runId}.${++seq}`) => {
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id, from, ...message }] } }] }] });
  const headers: Record<string, string> = appSecret ? { 'x-hub-signature-256': `sha256=${createHmac('sha256', appSecret).update(raw).digest('hex')}` } : {};
  return call('POST', '/webhooks/whatsapp', { raw, headers });
};
const text = (body: string) => ({ type: 'text', text: { body } });

// Far from the demo seed, so this run's pharmacy is the only result.
const SITE = { latitude: 12.9716 + randomInt(1000) / 1e6, longitude: 77.5946 };
const pharmacyDigits = `9177${String(runId).slice(-8)}`;
const customer = `9198${String(runId).slice(-8)}`;
const brand = `Smokecillin ${runId}`;

async function main() {
  // Platform
  let r = await call('GET', '/health');
  check('GET /health 200', r.status === 200, JSON.stringify(r.body));
  r = await call('GET', '/ready');
  check('GET /ready 200 (DB reachable)', r.status === 200, JSON.stringify(r.body));
  check('helmet security headers', r.headers.get('x-content-type-options') === 'nosniff' && !!r.headers.get('strict-transport-security'));
  r = await call('GET', '/docs/json');
  check('OpenAPI spec served', r.status === 200 && typeof field(r.body, 'paths') === 'object');
  r = await call('GET', '/nope');
  check('unknown route 404', r.status === 404);

  // Auth
  r = await call('GET', '/admin/pharmacies');
  check('admin route without key 401', r.status === 401, JSON.stringify(r.body));
  r = await call('GET', '/admin/pharmacies', { admin: 'wrong-key' });
  check('admin route with wrong key 401', r.status === 401);
  r = await call('POST', '/reservations', { body: {} });
  check('POST /reservations without key 401', r.status === 401);

  // Webhook verification handshake
  r = await call('GET', `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=4242`);
  check('Meta verify handshake echoes challenge', r.status === 200 && String(r.body) === '4242');
  r = await call('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=1');
  check('Meta verify with wrong token 403', r.status === 403);
  if (appSecret) {
    r = await call('POST', '/webhooks/whatsapp', { body: { entry: [] } });
    check('unsigned Meta webhook 401', r.status === 401);
    r = await call('POST', '/webhooks/whatsapp', { body: { entry: [] }, headers: { 'x-hub-signature-256': 'sha256=00' } });
    check('forged Meta signature 401', r.status === 401);
  }

  // Onboarding: pharmacy, medicine, stock
  r = await call('POST', '/admin/pharmacies', { admin: true, body: { name: 'Smoke Pharmacy', phoneNumber: `+${pharmacyDigits}`, address: 'MG Road', ...SITE, searchRadiusKm: 3 } });
  const pharmacyId = String(field(r.body, 'id') ?? '');
  const trialEnds = Number(field(r.body, 'subscriptionActiveUntil'));
  check('create pharmacy 201 with free trial', r.status === 201 && trialEnds > Date.now() + 13 * 86_400_000, `status ${r.status}`);
  r = await call('POST', '/admin/pharmacies', { admin: true, body: { name: 'Dup', phoneNumber: `+${pharmacyDigits}`, ...SITE } });
  check('duplicate pharmacy phone 409', r.status === 409);
  r = await call('POST', '/admin/pharmacies', { admin: true, body: { name: '', phoneNumber: 'x', latitude: 91, longitude: 0 } });
  check('invalid pharmacy payload 400', r.status === 400);
  r = await call('PATCH', '/admin/pharmacies/does-not-exist', { admin: true, body: { active: true } });
  check('patch unknown pharmacy 404', r.status === 404);

  r = await call('POST', '/admin/medicines', { admin: true, body: { brandName: brand, genericName: 'Smokecillin', aliases: [`SMK ${runId}`], requiresPrescription: true } });
  const medicineId = String(field(r.body, 'id') ?? '');
  check('create medicine 201 (prescription flag)', r.status === 201 && field(r.body, 'requiresPrescription') === true);
  r = await call('POST', '/admin/medicines', { admin: true, body: { brandName: brand } });
  check('duplicate medicine 409', r.status === 409);

  r = await call('POST', `/pharmacies/${pharmacyId}/inventory`, { admin: true, body: { medicineId: 'nope', status: 'IN_STOCK' } });
  check('stock for unknown medicine 404', r.status === 404);
  r = await call('POST', `/pharmacies/${pharmacyId}/inventory`, { admin: true, body: { medicineId, status: 'OUT_OF_STOCK' } });
  check('set stock via JSON 200', r.status === 200 && field(r.body, 'status') === 'OUT_OF_STOCK');
  r = await call('POST', `/pharmacies/${pharmacyId}/inventory/import`, { admin: true, type: 'text/csv', raw: `medicine,stock\n${brand},12\nCrocin,YES\nNotAMedicine,YES\nTelma 40,maybe\n` });
  check('CSV stock import (2 updated, 2 rejected)', r.status === 200 && field(r.body, 'updated') === 2 && (field(r.body, 'rejected') as unknown[]).length === 2, JSON.stringify(r.body));
  r = await call('GET', `/pharmacies/${pharmacyId}/inventory`, { admin: true });
  check('list inventory shows imported quantity', Array.isArray(r.body) && r.body.some(x => field(x, 'medicineId') === medicineId && field(x, 'quantity') === 12));

  // Public search API
  r = await call('POST', '/searches', { body: { customerId: 'smoke', ...SITE, medicines: [brand, 'Crocin', 'xyzzy'] } });
  check('search finds the new pharmacy with full match', r.status === 200 && field(r.body, 'results', 0, 'pharmacy', 'id') === pharmacyId && field(r.body, 'results', 0, 'matched') === 2, JSON.stringify(field(r.body, 'results', 0, 'matched')));
  check('search reports unmatched + prescription-required', JSON.stringify(field(r.body, 'unmatched')) === '["xyzzy"]' && JSON.stringify(field(r.body, 'prescriptionRequired')) === JSON.stringify([brand]));
  check('search reports stock freshness', typeof field(r.body, 'results', 0, 'stockConfirmedAt') === 'number');
  r = await call('POST', '/searches', { body: { customerId: 'smoke', latitude: 0, longitude: 0, medicines: Array(11).fill('x') } });
  check('search with 11 medicines 400', r.status === 400);
  r = await call('POST', '/searches', { raw: '{"bad json', type: 'application/json' });
  check('malformed JSON 400', r.status === 400 && field(r.body, 'error', 'code') === 'VALIDATION_ERROR');
  r = await call('POST', '/searches', { raw: JSON.stringify({ pad: 'x'.repeat(1_100_000) }) });
  check('body over 1 MB rejected 413', r.status === 413);

  // WhatsApp customer journey
  r = await wa(customer, text('hi'));
  check('WA greeting 200', r.status === 200);
  r = await wa(customer, text(`${brand}, Crocin`));
  check('WA medicine text 200 (asks for location)', r.status === 200);
  r = await wa(customer, { type: 'location', location: SITE });
  check('WA location returns searchId', r.status === 200 && typeof field(r.body, 'searchId') === 'string', JSON.stringify(r.body));
  const pickId = `wamid.smoke.${runId}.pick`;
  r = await wa(customer, text('1'), pickId);
  check('WA reserve option 1 200', r.status === 200, JSON.stringify(r.body));
  r = await wa(customer, text('1'), pickId);
  check('WA duplicate delivery deduplicated', field(r.body, 'deduplicated') === true);
  r = await wa(customer, text('2'));
  check('WA pick outside list 200 (handled)', r.status === 200);
  r = await wa(customer, text('200, 300'));
  check('WA invalid coordinates 200 (handled)', r.status === 200);
  r = await wa(customer, { type: 'image', image: { id: 'x' } });
  check('WA unsupported media 200 (handled)', r.status === 200);

  // Pharmacy side over WhatsApp
  r = await wa(pharmacyDigits, text('YES'));
  check('pharmacy YES 200', r.status === 200);
  r = await wa(pharmacyDigits, text(`STOCK ${brand} 0`));
  check('pharmacy STOCK command 200', r.status === 200);
  r = await call('GET', `/pharmacies/${pharmacyId}/inventory`, { admin: true });
  check('STOCK command set quantity 0 (out of stock)', Array.isArray(r.body) && r.body.some(x => field(x, 'medicineId') === medicineId && field(x, 'status') === 'OUT_OF_STOCK'));

  r = await call('GET', `/admin/analytics/leads?since=${runId - 1000}`, { admin: true });
  const lead = Array.isArray(r.body) ? r.body.find(x => field(x, 'pharmacyId') === pharmacyId) : undefined;
  check('leads: 1 reservation, 1 confirmed for the pharmacy', field(lead, 'reservations') === 1 && field(lead, 'confirmed') === 1, JSON.stringify(lead));
  r = await call('GET', '/admin/analytics/overview', { admin: true });
  check('analytics overview 200', r.status === 200 && Number(field(r.body, 'searches')) > 0);
  r = await call('POST', '/pharmacy-requests/MED-000000/respond', { admin: true, body: { status: 'CONFIRMED' } });
  check('respond to unknown reservation 404', r.status === 404);

  // Opt-out
  await wa(customer, text('STOP'));
  r = await wa(customer, text(brand));
  check('WA after STOP is silent (optedOut)', field(r.body, 'optedOut') === true);

  // Subscription gate: lapsed pharmacy disappears from search
  r = await call('PATCH', `/admin/pharmacies/${pharmacyId}`, { admin: true, body: { subscriptionActiveUntil: Date.now() - 1000 } });
  check('lapse subscription 200', r.status === 200);
  r = await call('POST', '/searches', { body: { customerId: 'smoke', ...SITE, medicines: ['Crocin'] } });
  check('lapsed pharmacy hidden from search', r.status === 200 && !(field(r.body, 'results') as unknown[]).some(x => field(x, 'pharmacy', 'id') === pharmacyId));

  // Dial channel
  r = await call('POST', '/webhooks/dial', { body: { type: 'webhook.ping' } });
  check('Dial ping (unsigned allowed only without secret)', r.status === 200 || r.status === 401, String(r.status));

  // Rate limit last: it blocks /searches for this IP for a minute.
  let limited: Res | undefined;
  for (let i = 0; i < 70 && !limited; i++) {
    const s = await call('POST', '/searches', { body: { customerId: 'smoke', ...SITE, medicines: ['Crocin'] } });
    if (s.status === 429) limited = s;
  }
  check('search API rate-limited with 429 RATE_LIMITED', field(limited?.body, 'error', 'code') === 'RATE_LIMITED');
  r = await call('GET', '/health');
  check('health never rate-limited', r.status === 200);

  const failed = results.filter(x => !x.ok);
  console.log('| # | Check | Result | Detail |\n|---|---|---|---|');
  results.forEach((x, i) => console.log(`| ${i + 1} | ${x.name} | ${x.ok ? 'PASS' : 'FAIL'} | ${x.ok ? '' : x.detail.slice(0, 120).replace(/\|/g, '/')} |`));
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
