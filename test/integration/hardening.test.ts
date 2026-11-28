import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app/build-app.js';
import { env } from '../../src/config/env.js';
import { MemoryRepository } from '../../src/modules/core/memory-repository.js';
import { MockMessagingProvider } from '../../src/infrastructure/messaging/providers.js';

const CUSTOMER = '919800000001';
const P1 = '910000000001'; // ABC Medical, seed id p1
const KOLKATA = { latitude: 22.5726, longitude: 88.3639 };
const KEY = 'test-admin-key';
const saved = { ...env };

let seq = 0;
const metaBody = (from: string, message: Record<string, unknown>, id = `wamid.h${++seq}`) => ({
  entry: [{ changes: [{ value: { messages: [{ id, from, ...message }] } }] }],
});
const text = (body: string) => ({ type: 'text', text: { body } });

describe('hardening: prescriptions, freshness, races, CSV import, rate limit', () => {
  let repository: MemoryRepository;
  let messaging: MockMessagingProvider;
  let app: ReturnType<typeof buildApp>;
  const wa = (from: string, message: Record<string, unknown>, id?: string) => app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: metaBody(from, message, id) });
  const lastTo = (to: string) => messaging.messages.filter(m => m.to === to).at(-1)?.text ?? '';
  const csv = (body: string, pharmacyId = 'p1') => app.inject({ method: 'POST', url: `/pharmacies/${pharmacyId}/inventory/import`, headers: { 'content-type': 'text/csv', 'x-admin-key': KEY }, payload: body });

  beforeEach(async () => {
    Object.assign(env, { ADMIN_API_KEY: KEY, WHATSAPP_APP_SECRET: undefined, NODE_ENV: 'test' });
    repository = new MemoryRepository();
    messaging = new MockMessagingProvider();
    app = buildApp({ repository, messaging });
    await app.ready();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    Object.assign(env, saved);
    await app.close();
  });

  it('keeps development admin routes and unsigned WhatsApp webhooks closed by default', async () => {
    Object.assign(env, { NODE_ENV: 'development', ADMIN_API_KEY: undefined });
    expect((await app.inject({ url: '/admin/pharmacies' })).statusCode).toBe(401);
    expect((await wa(CUSTOMER, text('HELP'))).statusCode).toBe(401);
    expect((await app.inject({ url: '/health' })).statusCode).toBe(200);
    env.ADMIN_API_KEY = KEY;
    expect((await app.inject({ url: '/admin/pharmacies', headers: { 'x-admin-key': KEY } })).statusCode).toBe(200);
  });

  it('rejects more than ten medicines without persisting a search', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/searches',
      payload: { customerId: CUSTOMER, ...KOLKATA, medicines: Array(11).fill('Telma 40') },
    });
    expect(response.statusCode).toBe(400);
    expect((await repository.overview()).searches).toBe(0);
  });

  it('tells the customer which medicines need a prescription and how fresh the stock is', async () => {
    await wa(CUSTOMER, text('Telma 40, Ecosprin 75, xyzzy'));
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    const list = lastTo(CUSTOMER);
    expect(list).toContain('stock checked just now');
    expect(list).toContain('Carry a valid prescription for: Telma 40.');
    expect(list).not.toMatch(/prescription for:.*Ecosprin/);
    expect(list).toContain('Not recognised: xyzzy');

    const api = await app.inject({ method: 'POST', url: '/searches', payload: { customerId: 'c1', ...KOLKATA, medicines: ['Telma 40', 'xyzzy'] } });
    expect(api.json()).toMatchObject({ unmatched: ['xyzzy'], prescriptionRequired: ['Telma 40'] });
    expect(api.json().results[0].stockConfirmedAt).toEqual(expect.any(Number));
  });

  it('handles a message delivered twice at the same time exactly once, without acknowledging the in-flight copy', async () => {
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    const before = messaging.messages.length;
    // Hold the first delivery inside its send, so the redelivery arrives while it is still in flight.
    let release = () => {};
    let entered = () => {};
    const inSend = new Promise<void>(r => { entered = r; });
    const send = messaging.sendText.bind(messaging);
    messaging.sendText = async (to, body) => { await new Promise<void>(r => { release = r; entered(); }); return send(to, body); };
    const first = wa(CUSTOMER, text('Telma 40'), 'wamid.dup');
    await inSend;
    const second = await wa(CUSTOMER, text('Telma 40'), 'wamid.dup');
    expect(second.statusCode).toBe(503); // not 200: if the first copy fails now, Meta must still redeliver
    messaging.sendText = send;
    release();
    expect((await first).statusCode).toBe(200);
    expect((await wa(CUSTOMER, text('Telma 40'), 'wamid.dup')).json().deduplicated).toBe(true);
    expect(messaging.messages.length - before).toBe(1);
  });

  it('refuses a pharmacy YES that arrives after the reservation expired but before the sweeper ran', async () => {
    await wa(CUSTOMER, text('Telma 40'));
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    await wa(CUSTOMER, text('1'));
    const id = lastTo(`+${P1}`).match(/MED-\d+/)?.[0] ?? '';
    expect(id).not.toBe('');

    const later = Date.now() + env.RESERVATION_TTL_MINUTES * 60_000 + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await wa(P1, text(`YES ${id}`));
    expect(lastTo(P1)).toContain('no longer pending');
    expect((await repository.getReservation(id))?.status).toBe('PENDING'); // left for the sweeper to expire and notify
    expect(lastTo(CUSTOMER)).not.toContain('confirmed');
  });

  it('updates stock from the STOCK command with the same YES/NO/quantity rules as the CSV import', async () => {
    await wa(P1, text('STOCK Telma 40 0'));
    expect(lastTo(P1)).toBe('Stock updated: Telma 40 out of stock.');
    await wa(P1, text('STOCK Telma 40 maybe'));
    expect(lastTo(P1)).toContain('Please reply YES or NO');
  });

  it('imports stock from CSV and reports each rejected line', async () => {
    const res = await csv('medicine,stock\r\nTelma 40,0\nCrocin,YES\nThyronorm 50,25\n\nAzee 500,lots\nUnknownium,YES\n');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      updated: 3,
      rejected: [
        { line: 6, reason: 'stock must be YES, NO or a quantity' },
        { line: 7, reason: 'medicine not recognised: Unknownium' },
      ],
    });
    const rows = await repository.listInventory('p1');
    expect(rows.find(r => r.medicineId === 'm1')).toMatchObject({ status: 'OUT_OF_STOCK', quantity: 0 });
    expect(rows.find(r => r.medicineId === 'm4')).toMatchObject({ status: 'IN_STOCK' });
    expect(rows.find(r => r.medicineId === 'm6')).toMatchObject({ status: 'IN_STOCK', quantity: 25 });

    expect((await csv('Telma 40,YES', 'nope')).statusCode).toBe(404);
    const noKey = await app.inject({ method: 'POST', url: '/pharmacies/p1/inventory/import', headers: { 'content-type': 'text/csv' }, payload: 'Telma 40,YES' });
    expect(noKey.statusCode).toBe(401);
  });

  it('rate-limits the public search API with a 429 but never the webhooks', async () => {
    const search = () => app.inject({ method: 'POST', url: '/searches', payload: { customerId: 'c1', ...KOLKATA, medicines: ['Telma 40'] } });
    for (let i = 0; i < 60; i++) expect((await search()).statusCode).toBe(200);
    const limited = await search();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    for (let i = 0; i < 5; i++) expect((await wa(CUSTOMER, text('hi'))).statusCode).toBe(200);
  }, 30_000);
});
