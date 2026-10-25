import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { buildApp } from '../../src/app/build-app.js';
import { env } from '../../src/config/env.js';

describe('Dial Webhook & Voice Integration Tests', () => {
  let app: ReturnType<typeof buildApp>;
  const originalSecret = env.DIAL_WEBHOOK_SECRET;
  const originalNodeEnv = env.NODE_ENV;

  beforeEach(async () => {
    app = buildApp();
    await app.ready();
    (env as any).DIAL_WEBHOOK_SECRET = undefined;
    (env as any).NODE_ENV = 'test';
  });

  afterEach(async () => {
    (env as any).DIAL_WEBHOOK_SECRET = originalSecret;
    (env as any).NODE_ENV = originalNodeEnv;
    await app.close();
  });

  function computeDialSignature(secret: string, timestamp: string, rawBody: string): string {
    return createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');
  }

  describe('Signature Verification (HMAC SHA-256)', () => {
    const testSecret = 'dial_webhook_secret_xyz123';

    it('accepts request when valid HMAC SHA-256 signature and timestamp are provided', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const payloadObj = {
        id: `dial-sig-ok-${Date.now()}`,
        type: 'webhook.ping',
      };
      const rawBody = JSON.stringify(payloadObj);
      const signature = computeDialSignature(testSecret, ts, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': signature,
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, ping: 'pong' });
    });

    it('accepts request and processes payload when valid HMAC SHA-256 signature is provided on message.received event', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const payloadObj = {
        type: 'message.received',
        id: `signed-msg-${Date.now()}`,
        data: {
          from: '+919876599999',
          body: 'Paracetamol',
        },
      };
      const rawBody = JSON.stringify(payloadObj);
      const signature = computeDialSignature(testSecret, ts, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': signature,
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true });
    });

    it('accepts request and verifies signature with official Dial header format (t=<timestamp>,v1=<signature>)', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const payloadObj = {
        type: 'webhook.ping',
      };
      const rawBody = JSON.stringify(payloadObj);
      const hexSignature = computeDialSignature(testSecret, ts, rawBody);
      const officialHeader = `t=${ts},v1=${hexSignature}`;

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': officialHeader,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, ping: 'pong' });
    });

    it('rejects with 401 when timestamp is non-numeric or NaN', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = 'not-a-number';
      const rawBody = JSON.stringify({ type: 'webhook.ping' });
      const signature = computeDialSignature(testSecret, ts, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': signature,
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('rejects with 401 when x-dial-signature header is missing', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const rawBody = JSON.stringify({ type: 'webhook.ping' });

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: { code: 'INVALID_SIGNATURE', message: 'Invalid Dial webhook signature' },
      });
    });

    it('rejects with 401 when x-dial-timestamp header is missing', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const rawBody = JSON.stringify({ type: 'webhook.ping' });

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': 'some-signature',
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: { code: 'INVALID_SIGNATURE', message: 'Invalid Dial webhook signature' },
      });
    });

    it('rejects with 401 when timestamp is older than 300 seconds (replay prevention)', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const expiredTs = (Math.floor(Date.now() / 1000) - 305).toString();
      const rawBody = JSON.stringify({ type: 'webhook.ping' });
      const signature = computeDialSignature(testSecret, expiredTs, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': signature,
          'x-dial-timestamp': expiredTs,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('rejects with 401 when timestamp is more than 300 seconds in the future', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const futureTs = (Math.floor(Date.now() / 1000) + 310).toString();
      const rawBody = JSON.stringify({ type: 'webhook.ping' });
      const signature = computeDialSignature(testSecret, futureTs, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': signature,
          'x-dial-timestamp': futureTs,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('rejects with 401 when signature is computed with wrong secret', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const rawBody = JSON.stringify({ type: 'webhook.ping' });
      const invalidSignature = computeDialSignature('wrong-secret-key', ts, rawBody);

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': invalidSignature,
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('rejects with 401 when signature has different length than expected hex', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = testSecret;
      const ts = Math.floor(Date.now() / 1000).toString();
      const rawBody = JSON.stringify({ type: 'webhook.ping' });

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': 'short-bad-sig',
          'x-dial-timestamp': ts,
        },
        payload: rawBody,
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('rejects request in production when DIAL_WEBHOOK_SECRET is not configured', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = undefined;
      (env as any).NODE_ENV = 'production';

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: { type: 'webhook.ping' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    });

    it('allows unsigned request in non-production when DIAL_WEBHOOK_SECRET is unset', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = undefined;
      (env as any).NODE_ENV = 'development';

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: { type: 'webhook.ping' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, ping: 'pong' });
    });
  });

  describe('Event Types & Message Filtering', () => {
    it('returns ping pong on webhook.ping event', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `ping-${Date.now()}`,
          type: 'webhook.ping',
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, ping: 'pong' });
    });

    it('ignores non-message events (call.completed, message.delivered, call.answered)', async () => {
      const nonMessageTypes = ['call.completed', 'message.delivered', 'call.answered', 'contact.created'];

      for (const eventType of nonMessageTypes) {
        const res = await app.inject({
          method: 'POST',
          url: '/webhooks/dial',
          payload: {
            id: `non-msg-${eventType}-${Date.now()}`,
            type: eventType,
            data: { from: '+919999988888', callId: 'c1' },
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ received: true, ignored: true });
      }
    });

    it('returns skipped: true when data.from is missing or empty', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `no-from-${Date.now()}`,
          type: 'message.received',
          data: {
            body: '22.5726, 88.3639',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, skipped: true });
    });

    it('returns skipped: true when data.body is missing or empty', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `no-body-${Date.now()}`,
          type: 'message.received',
          data: {
            from: '+919876543210',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, skipped: true });
    });

    it('returns skipped: true when data.body contains only whitespace', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `whitespace-${Date.now()}`,
          type: 'message.received',
          data: {
            from: '+919876543210',
            body: '   \n  \t  ',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, skipped: true });
    });

    it('returns skipped: true when data property is completely missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `no-data-${Date.now()}`,
          type: 'message.received',
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true, skipped: true });
    });
  });

  describe('Deduplication', () => {
    it('deduplicates based on x-dial-event-id header', async () => {
      const eventId = `dedup-hdr-${Date.now()}`;
      const payload = {
        type: 'message.received',
        data: {
          from: '+919111222333',
          body: '22.5726, 88.3639',
        },
      };

      const firstRes = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: { 'x-dial-event-id': eventId },
        payload,
      });
      expect(firstRes.statusCode).toBe(200);
      expect(firstRes.json().deduplicated).toBeUndefined();

      const dupRes = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: { 'x-dial-event-id': eventId },
        payload,
      });
      expect(dupRes.statusCode).toBe(200);
      expect(dupRes.json()).toEqual({ received: true, deduplicated: true });
    });

    it('deduplicates based on body.id when x-dial-event-id header is absent', async () => {
      const eventId = `dedup-body-${Date.now()}`;
      const payload = {
        id: eventId,
        type: 'message.received',
        data: {
          from: '+919222333444',
          body: '22.5726, 88.3639',
        },
      };

      const firstRes = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload,
      });
      expect(firstRes.statusCode).toBe(200);
      expect(firstRes.json().deduplicated).toBeUndefined();

      const dupRes = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload,
      });
      expect(dupRes.statusCode).toBe(200);
      expect(dupRes.json()).toEqual({ received: true, deduplicated: true });
    });

    it('coordinates branch: does not drop pendingMedicineText and does not duplicate search when sendText fails on first attempt and succeeds on retry', async () => {
      let callCount = 0;
      const sentTexts: string[] = [];
      const testMessaging = {
        sendText: async (_to: string, text: string) => {
          callCount++;
          if (callCount === 1) {
            throw new Error('Outbound network timeout during medicine search dispatch');
          }
          sentTexts.push(text);
        },
        sendInteractiveMessage: async () => {},
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const userPhone = `+91987555${Date.now().toString().slice(-4)}`;

      // Step 1: Send medicine name (with dummy messaging so callCount stays 0)
      const setupApp = buildApp({ messaging: { sendText: async () => {}, sendInteractiveMessage: async () => {} }, store: testStore });
      await setupApp.ready();
      await setupApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'Telma 40',
          },
        },
      });
      await setupApp.close();

      const initialSearchesCount = testStore.searches.length;

      // Step 2: Send coordinates, but sendText throws 500
      const coordPayload = {
        type: 'message.received',
        id: `evt-coords-retry-${Date.now()}`,
        data: {
          from: userPhone,
          body: '22.5726, 88.3639',
        },
      };

      const failRes = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-event-id': coordPayload.id,
        },
        payload: coordPayload,
      });
      expect(failRes.statusCode).toBe(500);
      // Search created must have been rolled back to prevent duplicate search record
      expect(testStore.searches.length).toBe(initialSearchesCount);

      // Step 3: Dial retries coordinates delivery with same event ID
      const retryRes = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-event-id': coordPayload.id,
        },
        payload: coordPayload,
      });

      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.json().received).toBe(true);
      // Ensure searches increased by exactly 1 overall
      expect(testStore.searches.length).toBe(initialSearchesCount + 1);
      // Outbound message must contain medicine search results, NOT prompt to send medicine again
      expect(sentTexts).toHaveLength(1);
      expect(sentTexts[0]).toContain('Found 3 nearby pharmacy options for Telma 40');
      await customApp.close();
    });

    it('does not deduplicate event on retry if previous attempt failed before sending', async () => {
      let callCount = 0;
      const testMessaging = {
        sendText: async () => {
          callCount++;
          if (callCount === 1) {
            throw new Error('Outbound WhatsApp network blip');
          }
        },
        sendInteractiveMessage: async () => {},
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      // First attempt fails during sendText
      const res1 = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-event-id': 'evt-retry-send-error',
        },
        payload: {
          type: 'message.received',
          data: {
            from: '+919999977777',
            body: 'Paracetamol',
          },
        },
      });
      expect(res1.statusCode).toBe(500);

      // Retry attempt should succeed and NOT be marked deduplicated
      const res2 = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-event-id': 'evt-retry-send-error',
        },
        payload: {
          type: 'message.received',
          data: {
            from: '+919999977777',
            body: 'Paracetamol',
          },
        },
      });
      expect(res2.statusCode).toBe(200);
      expect(res2.json()).toEqual({ received: true });
      expect(callCount).toBe(2);
      await customApp.close();
    });
  });

  describe('Conversational Flow & Missing Coordinates', () => {
    it('sends prompt for location and asserts outbound message text when location is missing', async () => {
      const sentTexts: { to: string; text: string }[] = [];
      const testMessaging = {
        sendText: async (to: string, text: string) => {
          sentTexts.push({ to, text });
        },
        sendInteractiveMessage: async () => {},
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const userPhone = `+91987000${Date.now().toString().slice(-4)}`;
      const res = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'Paracetamol',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(sentTexts).toHaveLength(1);
      expect(sentTexts[0].to).toBe(userPhone);
      expect(sentTexts[0].text).toContain('Please share your location (coordinates: lat, lng)');
      await customApp.close();
    });

    it('sends matched pharmacies message and asserts outbound message text when location is provided', async () => {
      const sentTexts: { to: string; text: string }[] = [];
      const testMessaging = {
        sendText: async (to: string, text: string) => {
          sentTexts.push({ to, text });
        },
        sendInteractiveMessage: async () => {},
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const userPhone = `+91987111${Date.now().toString().slice(-4)}`;
      // 1. Send medicine first
      await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'Telma 40',
          },
        },
      });

      // 2. Send coordinates
      const res = await customApp.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          type: 'message.received',
          data: {
            from: userPhone,
            body: '22.5726, 88.3639',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(sentTexts).toHaveLength(2);
      expect(sentTexts[0].text).toContain('Please share your location');
      expect(sentTexts[1].to).toBe(userPhone);
      expect(sentTexts[1].text).toMatch(/Found \d+ nearby pharmacy options for Telma 40\. Search ID: /);
      await customApp.close();
    });
    it('Scenario: user sends medicine name first (missing coords), then provides coordinates', async () => {
      const userPhone = `+919333${Date.now().toString().slice(-6)}`;

      // Step 1: User sends medicine name without having shared location
      const step1Res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `step1-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'Telma 40',
          },
        },
      });

      expect(step1Res.statusCode).toBe(200);
      expect(step1Res.json()).toEqual({ received: true });

      // Step 2: User responds with latitude, longitude coordinates
      const step2Res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `step2-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: '22.5726, 88.3639',
          },
        },
      });

      expect(step2Res.statusCode).toBe(200);
      expect(step2Res.json()).toEqual({
        received: true,
        location: { latitude: 22.5726, longitude: 88.3639 },
      });
    });

    it('Scenario: user sends coordinates first, then searches for medicine', async () => {
      const userPhone = `+919444${Date.now().toString().slice(-6)}`;

      // Step 1: User shares coordinates first
      const step1Res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `cfirst-step1-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: '22.5726, 88.3639',
          },
        },
      });

      expect(step1Res.statusCode).toBe(200);
      expect(step1Res.json()).toEqual({
        received: true,
        location: { latitude: 22.5726, longitude: 88.3639 },
      });

      // Step 2: User sends multiple comma-separated medicines
      const step2Res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `cfirst-step2-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'Telma 40, Ecosprin 75',
          },
        },
      });

      expect(step2Res.statusCode).toBe(200);
      expect(step2Res.json()).toEqual({ received: true });
    });

    it('handles negative coordinates and varying whitespace correctly', async () => {
      const userPhone = `+919555${Date.now().toString().slice(-6)}`;

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `coord-fmt-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: ' -12.3456  ,   78.9101 ',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        received: true,
        location: { latitude: -12.3456, longitude: 78.9101 },
      });
    });

    it('handles unavailable/unregistered medicine gracefully without throwing', async () => {
      const userPhone = `+919666${Date.now().toString().slice(-6)}`;

      // Send coordinates first
      await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `unavail-coords-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: '22.5726, 88.3639',
          },
        },
      });

      // Search for completely unknown medicine
      const searchRes = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: {
          id: `unavail-search-${Date.now()}`,
          type: 'message.received',
          data: {
            from: userPhone,
            body: 'NonExistentExperimentalMedicine 500mg',
          },
        },
      });

      expect(searchRes.statusCode).toBe(200);
      expect(searchRes.json()).toEqual({ received: true });
    });
  });

  describe('Voice Fallback on Reservations', () => {
    it('calls placeVoiceCall only as a fallback when sendInteractiveMessage throws', async () => {
      let interactiveAttempted = false;
      let voiceCallAttempted = false;
      let voiceCallRecipient = '';
      let voiceInstruction = '';

      const testMessaging = {
        sendText: async () => {},
        sendInteractiveMessage: async () => {
          interactiveAttempted = true;
          throw new Error('Network timeout sending interactive WhatsApp message');
        },
        placeVoiceCall: async (to: string, instruction: string) => {
          voiceCallAttempted = true;
          voiceCallRecipient = to;
          voiceInstruction = instruction;
          return { callId: 'test-call-id-999' };
        },
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const searchRes = await customApp.inject({
        method: 'POST',
        url: '/searches',
        payload: {
          customerId: 'c_voice_fallback',
          latitude: 22.5726,
          longitude: 88.3639,
          medicines: ['Telma 40'],
        },
      });
      const searchId = searchRes.json().searchId;

      const res = await customApp.inject({
        method: 'POST',
        url: '/reservations',
        payload: {
          searchId,
          customerId: 'c_voice_fallback',
          pharmacyId: 'p1',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(interactiveAttempted).toBe(true);
      expect(voiceCallAttempted).toBe(true);
      expect(voiceCallRecipient).toBe('+910000000001');
      expect(voiceInstruction).toContain('Urgent medicine reservation');
      await customApp.close();
    });

    it('does not trigger voice call when sendInteractiveMessage succeeds', async () => {
      let voiceCallAttempted = false;
      const testMessaging = {
        sendText: async () => {},
        sendInteractiveMessage: async () => {},
        placeVoiceCall: async () => {
          voiceCallAttempted = true;
          return { callId: 'unexpected-call' };
        },
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const searchRes = await customApp.inject({
        method: 'POST',
        url: '/searches',
        payload: {
          customerId: 'c_interactive_success',
          latitude: 22.5726,
          longitude: 88.3639,
          medicines: ['Telma 40'],
        },
      });
      const searchId = searchRes.json().searchId;

      const res = await customApp.inject({
        method: 'POST',
        url: '/reservations',
        payload: {
          searchId,
          customerId: 'c_interactive_success',
          pharmacyId: 'p1',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(voiceCallAttempted).toBe(false);
      await customApp.close();
    });

    it('returns 201 even when both interactive message and voice fallback throw', async () => {
      const testMessaging = {
        sendText: async () => {},
        sendInteractiveMessage: async () => {
          throw new Error('Interactive message down');
        },
        placeVoiceCall: async () => {
          throw new Error('Voice API down');
        },
      };

      const testStore = new (await import('../../src/modules/core/domain.js')).Store();
      const customApp = buildApp({ messaging: testMessaging, store: testStore });
      await customApp.ready();

      const searchRes = await customApp.inject({
        method: 'POST',
        url: '/searches',
        payload: {
          customerId: 'c_both_fail',
          latitude: 22.5726,
          longitude: 88.3639,
          medicines: ['Telma 40'],
        },
      });
      const searchId = searchRes.json().searchId;

      const res = await customApp.inject({
        method: 'POST',
        url: '/reservations',
        payload: {
          searchId,
          customerId: 'c_both_fail',
          pharmacyId: 'p1',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json().status).toBe('PENDING');
      await customApp.close();
    });
  });
});
