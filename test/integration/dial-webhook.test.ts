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

    it('rejects unsigned requests in development when DIAL_WEBHOOK_SECRET is unset', async () => {
      (env as any).DIAL_WEBHOOK_SECRET = undefined;
      (env as any).NODE_ENV = 'development';

      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        payload: { type: 'webhook.ping' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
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

    it('deduplicates a signed delivery without a body ID', async () => {
      env.DIAL_WEBHOOK_SECRET = 'unit-test-secret';
      const payload = JSON.stringify({ type: 'message.received', data: { from: '+919111222333', body: 'HELLO' } });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = computeDialSignature(env.DIAL_WEBHOOK_SECRET, timestamp, payload);
      const deliver = (eventId: string) => app.inject({
        method: 'POST',
        url: '/webhooks/dial',
        headers: {
          'content-type': 'application/json',
          'x-dial-signature': `t=${timestamp},v1=${signature}`,
          'x-dial-event-id': eventId,
        },
        payload,
      });

      const first = await deliver('first');
      expect(first.statusCode).toBe(200);
      expect(first.json().deduplicated).toBeUndefined();
      const duplicate = await deliver('second');
      expect(duplicate.statusCode).toBe(200);
      expect(duplicate.json().deduplicated).toBe(true);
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
  });
});
