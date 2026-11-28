import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app/build-app.js';
import { env } from '../../src/config/env.js';
import { MemoryRepository } from '../../src/modules/core/memory-repository.js';
import { MockMessagingProvider } from '../../src/infrastructure/messaging/providers.js';
import { MockSpeechProvider } from '../../src/infrastructure/speech/speech.js';
import { t } from '../../src/modules/whatsapp/i18n.js';

// Languages, voice notes, the off-topic guardrail, one-time prescription links and Pro reports, through the Meta webhook.
const CUSTOMER = '919800000001';
const P1 = '910000000001'; // ABC Medical, nearest to the demo point
const KOLKATA = { latitude: 22.5726, longitude: 88.3639 };
const saved = { ...env };
const en = t('en');

let seq = 0;
const metaBody = (from: string, message: Record<string, unknown>) => ({
  entry: [{ changes: [{ value: { messages: [{ id: `wamid.a${++seq}`, from, ...message }] } }] }],
});
const text = (body: string) => ({ type: 'text', text: { body } });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

describe('WhatsApp assistant features', () => {
  let repository: MemoryRepository;
  let messaging: MockMessagingProvider;
  let speech: MockSpeechProvider;
  let app: ReturnType<typeof buildApp>;
  const wa = (from: string, message: Record<string, unknown>) => app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: metaBody(from, message) });
  const lastTo = (to: string) => messaging.messages.filter(m => m.to === to).at(-1)?.text ?? '';
  const reserveAtP1 = async () => {
    await wa(CUSTOMER, text('Telma 40'));
    await wa(CUSTOMER, { type: 'location', location: KOLKATA });
    await wa(CUSTOMER, text('1'));
    return lastTo(`+${P1}`).match(/MED-\d+/)?.[0] ?? '';
  };

  beforeEach(async () => {
    Object.assign(env, { ADMIN_API_KEY: undefined, WHATSAPP_APP_SECRET: undefined, NODE_ENV: 'test', PUBLIC_BASE_URL: undefined });
    repository = new MemoryRepository();
    messaging = new MockMessagingProvider();
    speech = new MockSpeechProvider();
    app = buildApp({ repository, messaging, speech });
    await app.ready();
  });
  afterEach(async () => {
    Object.assign(env, saved);
    await app.close();
  });

  describe('language', () => {
    it('lists languages on LANGUAGE and continues in the one the customer types', async () => {
      await wa(CUSTOMER, text('LANGUAGE'));
      expect(lastTo(CUSTOMER)).toContain('বাংলা (Bengali)');
      await wa(CUSTOMER, text('bangla'));
      expect(lastTo(CUSTOMER)).toBe(t('bn').languageSet);
      await wa(CUSTOMER, text('Telma 40'));
      expect(lastTo(CUSTOMER)).toBe(t('bn').askLocation);
    });

    it('reads medicine names typed in an Indian script and replies in that language', async () => {
      speech = new MockSpeechProvider({ text: '' }, { 'টেলমা ৪০': { text: 'Telma 40', languageCode: 'bn-IN' } });
      await app.close();
      app = buildApp({ repository, messaging, speech });
      await wa(CUSTOMER, { type: 'location', location: KOLKATA });
      await wa(CUSTOMER, text('টেলমা ৪০'));
      expect(lastTo(CUSTOMER)).toContain('ABC Medical');
      expect(lastTo(CUSTOMER)).toContain(t('bn').replyToReserve);
      expect((await repository.getSession(`wa:${CUSTOMER}`))?.language).toBe('bn');
    });

    it('offers the language menu once, on the first results only', async () => {
      await wa(CUSTOMER, { type: 'location', location: KOLKATA });
      await wa(CUSTOMER, text('Telma 40'));
      expect(lastTo(CUSTOMER)).toContain(en.languageHint);
      await wa(CUSTOMER, text('Telma 40'));
      expect(lastTo(CUSTOMER)).not.toContain(en.languageHint);
    });
  });

  describe('voice notes', () => {
    const voice = (id: string) => ({ type: 'audio', audio: { id, mime_type: 'audio/ogg; codecs=opus' } });

    it('transcribes, confirms what it heard, and searches on OK', async () => {
      messaging.media.set('aud1', { body: new Blob([new Uint8Array(500)]), mimeType: 'audio/ogg' });
      speech.transcript = { text: 'I need telma 40 and crocin please', languageCode: 'hi-IN' };
      await wa(CUSTOMER, { type: 'location', location: KOLKATA });
      await wa(CUSTOMER, voice('aud1'));
      expect(speech.received).toHaveLength(1);
      expect(lastTo(CUSTOMER)).toBe(t('hi').heard('Telma 40, Paracetamol 500'));
      const res = await wa(CUSTOMER, text('ok'));
      expect(res.json().searchId).toEqual(expect.any(String));
      expect(lastTo(CUSTOMER)).toContain('ABC Medical');
      expect(lastTo(CUSTOMER)).toContain(t('hi').replyToReserve);
    });

    it('does not search a pending voice note once the customer types something else', async () => {
      messaging.media.set('aud1', { body: new Blob([new Uint8Array(10)]), mimeType: 'audio/ogg' });
      speech.transcript = { text: 'telma 40' };
      await wa(CUSTOMER, { type: 'location', location: KOLKATA });
      await wa(CUSTOMER, voice('aud1'));
      await wa(CUSTOMER, text('Ecosprin 75'));
      await wa(CUSTOMER, text('yes'));
      expect(lastTo(CUSTOMER)).toContain(en.notRecognised('yes'));
    });

    it('asks again when no medicine is heard or the note is too long, and never downloads oversize audio into speech', async () => {
      messaging.media.set('quiet', { body: new Blob([new Uint8Array(10)]), mimeType: 'audio/ogg' });
      speech.transcript = { text: 'hello is anyone there' };
      await wa(CUSTOMER, voice('quiet'));
      expect(lastTo(CUSTOMER)).toBe(en.voiceNotUnderstood);
      messaging.media.set('long', { body: new Blob([new Uint8Array(2 * 1024 * 1024)]), mimeType: 'audio/ogg' });
      await wa(CUSTOMER, voice('long'));
      expect(lastTo(CUSTOMER)).toBe(en.voiceNotUnderstood);
      expect(speech.received).toHaveLength(1);
    });

    it('tells the customer to type when the speech service fails, without failing the webhook', async () => {
      messaging.media.set('aud1', { body: new Blob([new Uint8Array(10)]), mimeType: 'audio/ogg' });
      speech.transcribe = async () => { throw new Error('Sarvam /speech-to-text failed (503)'); };
      expect((await wa(CUSTOMER, voice('aud1'))).statusCode).toBe(200);
      expect(lastTo(CUSTOMER)).toBe(en.voiceUnavailable);
    });

    it('says voice is unavailable when no speech provider is configured', async () => {
      await app.close();
      app = buildApp({ repository, messaging });
      await wa(CUSTOMER, voice('aud1'));
      expect(lastTo(CUSTOMER)).toBe(en.voiceUnavailable);
    });
  });

  describe('guardrail', () => {
    it('answers off-topic questions and chat with the boundary message only', async () => {
      for (const q of ['what is the capital of france?', 'can you diagnose my fever and tell me what to take', 'sell me some tablets cheap right now']) {
        await wa(CUSTOMER, text(q));
        expect(lastTo(CUSTOMER)).toBe(en.outOfScope);
      }
      expect(await repository.getSession(`wa:${CUSTOMER}`)).not.toHaveProperty('pendingMedicineText', expect.any(String));
    });

    it('still finds the medicine inside a sentence, and never treats a plain list as chat', async () => {
      await wa(CUSTOMER, { type: 'location', location: KOLKATA });
      await wa(CUSTOMER, text('where can I get telma 40?'));
      expect(lastTo(CUSTOMER)).toContain('1. ABC Medical');
      await wa(CUSTOMER, text('Telma 40, Crocin, Azithral 500, Ecosprin 75, Metformin 500'));
      expect(lastTo(CUSTOMER)).toContain('1. ABC Medical');
    });
  });

  describe('prescription link', () => {
    const image = (id: string) => ({ type: 'image', image: { id, mime_type: 'image/png' } });
    const confirmAtP1 = async () => {
      const id = await reserveAtP1();
      await wa(P1, text(`YES ${id}`));
      return id;
    };

    it('lets the confirmed pharmacy open the photo exactly once', async () => {
      Object.assign(env, { PUBLIC_BASE_URL: 'https://rx.example' });
      messaging.media.set('img1', { body: new Blob([PNG]), mimeType: 'image/png' });
      const id = await confirmAtP1();
      expect(lastTo(CUSTOMER)).toContain(en.sendPrescription);

      await wa(CUSTOMER, image('img1'));
      expect(lastTo(CUSTOMER)).toBe(en.prescriptionSent);
      const sent = lastTo(`+${P1}`);
      expect(sent).toContain(`Prescription for ${id}`);
      const url = sent.match(/https:\/\/rx\.example(\/rx\/[\w-]{43})$/)?.[1] ?? '';
      expect(url).not.toBe('');

      // GET only shows the button, so link previews do not burn the view.
      for (let i = 0; i < 2; i++) {
        const page = await app.inject({ method: 'GET', url });
        expect(page.statusCode).toBe(200);
        expect(page.body).toContain('View prescription');
        expect(page.headers['cache-control']).toBe('no-store');
      }
      const view = () => app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
      const first = await view();
      expect(first.statusCode).toBe(200);
      expect(first.headers['content-type']).toBe('image/png');
      expect(first.headers['cache-control']).toBe('no-store');
      expect(new Uint8Array(first.rawPayload)).toEqual(PNG);
      expect((await view()).statusCode).toBe(410);
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(410);
    });

    it('refuses forged tokens and non-raster media', async () => {
      Object.assign(env, { PUBLIC_BASE_URL: 'https://rx.example' });
      expect((await app.inject({ method: 'GET', url: '/rx/short' })).statusCode).toBe(410);
      expect((await app.inject({ method: 'GET', url: `/rx/${'a'.repeat(43)}` })).statusCode).toBe(410);
      messaging.media.set('svg', { body: new Blob(['<svg onload="alert(1)"/>']), mimeType: 'image/svg+xml' });
      await confirmAtP1();
      await wa(CUSTOMER, image('svg'));
      const url = lastTo(`+${P1}`).match(/\/rx\/[\w-]{43}$/)?.[0] ?? '';
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(410);
    });

    it('forwards nothing before a pharmacy confirms, or when the feature is off', async () => {
      await wa(CUSTOMER, image('img1'));
      expect(lastTo(CUSTOMER)).toBe(en.unsupported);
      Object.assign(env, { PUBLIC_BASE_URL: 'https://rx.example' });
      await reserveAtP1();
      const toPharmacy = messaging.messages.filter(m => m.to === `+${P1}`).length;
      await wa(CUSTOMER, image('img1'));
      expect(lastTo(CUSTOMER)).toBe(en.noConfirmedReservation);
      expect(messaging.messages.filter(m => m.to === `+${P1}`)).toHaveLength(toPharmacy);
    });
  });

  describe('pharmacy REPORT', () => {
    it('is a Pro feature: basic shops get the upgrade note, Pro shops get their numbers', async () => {
      await reserveAtP1();
      await wa(P1, text('REPORT'));
      expect(lastTo(P1)).toContain('Pro plan');
      const patched = await app.inject({ method: 'PATCH', url: '/admin/pharmacies/p1', payload: { plan: 'pro' } });
      expect(patched.json().plan).toBe('pro');
      await wa(P1, text('report'));
      expect(lastTo(P1)).toContain('Last 30 days: 1 reservation requests, 0 confirmed.');
      expect(lastTo(P1)).toContain('Searched nearby, not in stock with you');
    });
  });
});
