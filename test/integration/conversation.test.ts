import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { buildApp } from '../../src/app/build-app.js';
import { env } from '../../src/config/env.js';
import { MemoryRepository } from '../../src/modules/core/memory-repository.js';
import { MockMessagingProvider } from '../../src/infrastructure/messaging/providers.js';

const CUSTOMER = '919800000001'; // Meta sends bare digits
const P1 = '910000000001'; // ABC Medical (+910000000001), nearest to the demo point
const P2 = '910000000002'; // City Pharmacy
const KOLKATA = { latitude: 22.5726, longitude: 88.3639 };
const saved = { ...env };

let seq = 0;
const metaBody = (from: string, message: Record<string, unknown>) => ({
  entry: [{ changes: [{ value: { messages: [{ id: `wamid.${++seq}`, from, ...message }] } }] }],
});
const text = (body: string) => ({ type: 'text', text: { body } });

describe('WhatsApp conversation (Meta Cloud webhook)', () => {
  let repository: MemoryRepository;
  let messaging: MockMessagingProvider;
  let app: ReturnType<typeof buildApp>;
  const wa = (from: string, message: Record<string, unknown>) => app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: metaBody(from, message) });
  const lastTo = (to: string) => messaging.messages.filter(m => m.to === to).at(-1)?.text ?? '';
  const reservationId = () => lastTo(`+${P1}`).match(/MED-\d+/)?.[0] ?? '';

  // Customer searches Telma 40 near the demo point, then reserves option 1 (ABC Medical).
  const reserveAtP1 = async () => {
    await wa(CUSTOMER, text('Telma 40'));
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    await wa(CUSTOMER, text('1'));
    return reservationId();
  };

  beforeEach(async () => {
    Object.assign(env, { ADMIN_API_KEY: undefined, WHATSAPP_APP_SECRET: undefined, NODE_ENV: 'test' });
    repository = new MemoryRepository();
    messaging = new MockMessagingProvider();
    app = buildApp({ repository, messaging });
    await app.ready();
  });
  afterEach(async () => {
    Object.assign(env, saved);
    await app.close();
  });

  it('runs search, reservation and pharmacy confirmation end to end', async () => {
    await wa(CUSTOMER, text('Telma 40'));
    expect(lastTo(CUSTOMER)).toContain('share your location');

    const results = await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    expect(results.json().searchId).toEqual(expect.any(String));
    const list = lastTo(CUSTOMER);
    expect(list).toMatch(/^1\. ABC Medical/);
    expect(list).toContain('2. City Pharmacy');
    expect(list).not.toContain('HealthPoint'); // stock UNKNOWN is never offered
    expect(list).toContain('Reply 1, 2 or 3 to reserve.');

    await wa(CUSTOMER, text('1'));
    expect(lastTo(CUSTOMER)).toContain('Request sent');
    const id = reservationId();
    expect(id).toMatch(/^MED-\d{6}$/);
    expect(lastTo(`+${P1}`)).toContain(`YES ${id} | NO ${id}`);

    // Pharmacy taps the reply button: Cloud delivers the button id as interactive.button_reply.id.
    await wa(P1, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: `YES ${id}`, title: `YES ${id}` } } });
    expect((await repository.getReservation(id))?.status).toBe('CONFIRMED');
    expect(lastTo(CUSTOMER)).toContain('ABC Medical confirmed your reservation');
    expect(lastTo(CUSTOMER)).toContain('https://maps.google.com/?q=22.5726,88.3639');
    expect(lastTo(P1)).toContain(`Confirmed ${id}`);
  });

  it('reuses the saved location for the next search', async () => {
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    expect(lastTo(CUSTOMER)).toBe('Location received. Now send the medicine name.');
    await wa(CUSTOMER, text('telma, crocine, xyzzy'));
    expect(lastTo(CUSTOMER)).toContain('1. ABC Medical');
    expect(lastTo(CUSTOMER)).toContain('Not recognised: xyzzy');
  });

  it('tells the customer when the pharmacy declines with plain NO', async () => {
    const id = await reserveAtP1();
    await wa(P1, text('no'));
    expect((await repository.getReservation(id))?.status).toBe('CANCELLED');
    expect(lastTo(CUSTOMER)).toContain('ABC Medical cannot fulfil');
    expect(lastTo(P1)).toContain(`Declined ${id}`);
  });

  it('refuses a pharmacy answering another pharmacy reservation', async () => {
    const id = await reserveAtP1();
    await wa(P2, text(`YES ${id}`));
    expect(lastTo(P2)).toBe('No pending reservation found.');
    expect((await repository.getReservation(id))?.status).toBe('PENDING');
  });

  it('answers a second YES without failing the webhook', async () => {
    const id = await reserveAtP1();
    await wa(P1, text(`YES ${id}`));
    const again = await wa(P1, text(`YES ${id}`));
    expect(again.statusCode).toBe(200);
    expect(lastTo(P1)).toContain('no longer pending');
  });

  it('lets a pharmacy update stock by WhatsApp, and a later STOCK YES clears the old quantity', async () => {
    await wa(P1, text('STOCK crocin 5'));
    expect(lastTo(P1)).toBe('Stock updated: Paracetamol 500 quantity 5.');
    expect((await repository.findInventory(['p1'], ['m4']))[0]).toMatchObject({ status: 'IN_STOCK', quantity: 5 });
    await wa(P1, text('STOCK crocin YES'));
    expect((await repository.findInventory(['p1'], ['m4']))[0]).not.toHaveProperty('quantity');
    await wa(P1, text('STOCK crocin 0'));
    expect((await repository.findInventory(['p1'], ['m4']))[0]?.status).toBe('OUT_OF_STOCK');
  });

  it('stops messaging an opted-out customer until START', async () => {
    await wa(CUSTOMER, text('STOP'));
    expect(lastTo(CUSTOMER)).toContain('opted out');
    const before = messaging.messages.length;
    const silent = await wa(CUSTOMER, text('Telma 40'));
    expect(silent.json().optedOut).toBe(true);
    expect(messaging.messages).toHaveLength(before);
    await wa(CUSTOMER, text('START'));
    expect(lastTo(CUSTOMER)).toContain('Welcome to HealthOS');
  });

  it('retries a failed results message without duplicating the search', async () => {
    let failOnce = true;
    messaging.sendText = async (to, body) => {
      if (failOnce && body.includes('Reply 1, 2 or 3')) { failOnce = false; throw new Error('provider down'); }
      messaging.messages.push({ to, text: body });
    };
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    const payload = metaBody(CUSTOMER, text('Telma 40'));
    const first = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload });
    expect(first.statusCode).toBe(500);
    expect((await repository.overview()).searches).toBe(0);
    const retry = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload });
    expect(retry.statusCode).toBe(200);
    expect((await repository.overview()).searches).toBe(1);
  });

  it('falls back to a voice call when the pharmacy message fails', async () => {
    messaging.sendInteractiveMessage = async () => { throw new Error('outside 24h window'); };
    await reserveAtP1();
    expect(messaging.calls).toEqual([{ to: `+${P1}`, instruction: expect.stringContaining('Please confirm or decline') }]);
    expect(lastTo(CUSTOMER)).toContain('Request sent');
  });

  it('cancels the request and tells the customer when the pharmacy cannot be reached at all', async () => {
    const interactive = messaging.sendInteractiveMessage.bind(messaging);
    messaging.sendInteractiveMessage = async () => { throw new Error('outside 24h window'); };
    messaging.placeVoiceCall = async () => { throw new Error('voice down'); };
    await wa(CUSTOMER, text('Telma 40'));
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    expect((await wa(CUSTOMER, text('1'))).statusCode).toBe(200);
    expect(lastTo(CUSTOMER)).toContain('Could not reach that pharmacy');
    // The failed request is not left PENDING, so the customer can retry at once.
    messaging.sendInteractiveMessage = interactive;
    await wa(CUSTOMER, text('1'));
    expect(lastTo(CUSTOMER)).toContain('Request sent');
  });

  it('still answers the pharmacy when the confirmation to the customer fails', async () => {
    const id = await reserveAtP1();
    const send = messaging.sendText.bind(messaging);
    messaging.sendText = async (to, body) => { if (to === CUSTOMER) throw new Error('provider down'); return send(to, body); };
    // A 500 here would make Meta retry into "no longer pending" while the lead stays confirmed.
    expect((await wa(P1, text(`YES ${id}`))).statusCode).toBe(200);
    expect(lastTo(P1)).toContain(`Confirmed ${id}`);
    expect((await repository.getReservation(id))?.status).toBe('CONFIRMED');
  });

  it('handles the rest of a webhook batch when one message keeps failing, and does not redo them on retry', async () => {
    const send = messaging.sendText.bind(messaging);
    messaging.sendText = async (to, body) => { if (to === P2) throw new Error('recipient blocked'); return send(to, body); };
    const payload = { entry: [{ changes: [{ value: { messages: [{ id: 'wamid.b1', from: P2, ...text('HELP') }, { id: 'wamid.b2', from: CUSTOMER, ...text('hi') }] } }] }] };
    expect((await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload })).statusCode).toBe(500);
    expect(lastTo(CUSTOMER)).toContain('Welcome to HealthOS');
    const sent = messaging.messages.length;
    expect((await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload })).statusCode).toBe(500);
    expect(messaging.messages).toHaveLength(sent);
  });

  it('hides pharmacies whose subscription lapsed', async () => {
    await repository.updatePharmacy('p1', { subscriptionActiveUntil: Date.now() - 1 });
    const res = await app.inject({ method: 'POST', url: '/searches', payload: { customerId: 'c1', ...KOLKATA, medicines: ['Telma 40'] } });
    expect(res.json().results.map((r: { pharmacy: { id: string } }) => r.pharmacy.id)).toEqual(['p2', 'p3']);
  });

  it('rejects webhooks with a bad Meta signature and accepts a valid one', async () => {
    Object.assign(env, { WHATSAPP_APP_SECRET: 'app-secret' });
    const raw = JSON.stringify(metaBody(CUSTOMER, text('hi')));
    const sig = `sha256=${createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
    const post = (signature?: string) => app.inject({ method: 'POST', url: '/webhooks/whatsapp', headers: { 'content-type': 'application/json', ...(signature ? { 'x-hub-signature-256': signature } : {}) }, payload: raw });
    expect((await post()).statusCode).toBe(401);
    expect((await post(`sha256=${'0'.repeat(64)}`)).statusCode).toBe(401);
    expect((await post(sig)).statusCode).toBe(200);
  });

  it('requires the admin key for pharmacy responses and admin routes', async () => {
    Object.assign(env, { ADMIN_API_KEY: 'admin-key' });
    const id = await reserveAtP1();
    const respond = (headers: Record<string, string>) => app.inject({ method: 'POST', url: `/pharmacy-requests/${id}/respond`, headers, payload: { status: 'CONFIRMED' } });
    expect((await respond({})).statusCode).toBe(401);
    expect((await respond({ 'x-admin-key': 'wrong' })).statusCode).toBe(401);
    expect((await respond({ 'x-admin-key': 'admin-key' })).json().status).toBe('CONFIRMED');
    expect((await app.inject({ method: 'GET', url: '/admin/analytics/overview' })).statusCode).toBe(401);
  });

  it('onboards a pharmacy on a free trial with a normalised phone number', async () => {
    const res = await app.inject({ method: 'POST', url: '/admin/pharmacies', payload: { name: 'New Pharma', phoneNumber: '+91 98300-12345', latitude: 22.57, longitude: 88.36 } });
    expect(res.statusCode).toBe(201);
    const pharmacy = res.json();
    expect(pharmacy.phoneNumber).toBe('+919830012345');
    expect(pharmacy.subscriptionActiveUntil).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    const dup = await app.inject({ method: 'POST', url: '/admin/pharmacies', payload: { name: 'Dup', phoneNumber: '919830012345', latitude: 22.57, longitude: 88.36 } });
    expect(dup.statusCode).toBe(409);
    // A bare local number would never match Meta's sender digits.
    const local = await app.inject({ method: 'POST', url: '/admin/pharmacies', payload: { name: 'Local', phoneNumber: '98300 12346', latitude: 22.57, longitude: 88.36 } });
    expect(local.statusCode).toBe(400);
  });
});
