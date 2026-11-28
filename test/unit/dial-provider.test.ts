import { describe, it, expect, vi, afterEach } from 'vitest';
import { DialMessagingProvider } from '../../src/infrastructure/messaging/providers.js';

describe('DialMessagingProvider Unit Tests', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('constructor & configuration', () => {
    it('uses default baseUrl when none provided', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-1' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('test-api-key', '+1234567890');
      await provider.sendText('+919876543210', 'Hello Dial');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe('https://api.getdial.ai/v1/messages');
    });

    it('uses custom baseUrl when provided', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-2' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider(
        'custom-key',
        '+1234567890',
        'https://custom.dial.internal'
      );
      await provider.sendText('+919876543210', 'Hello Custom');

      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe('https://custom.dial.internal/v1/messages');
    });
  });

  describe('sendText', () => {
    it('sends text message with fromNumber and correct headers', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-3' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('my-secret-key', '+15551234567');
      await provider.sendText('+919876543210', 'Your medicine is ready');

      expect(mockFetch).toHaveBeenCalledWith('https://api.getdial.ai/v1/messages', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer my-secret-key',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: '+919876543210',
          body: 'Your medicine is ready',
          channel: 'whatsapp',
          from: '+15551234567',
        }),
        signal: expect.any(AbortSignal),
      });
    });

    it('omits from property when fromNumber is not provided', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-4' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('key-without-from');
      await provider.sendText('+919876543210', 'No from number test');

      const [, req] = mockFetch.mock.calls[0];
      const parsedBody = JSON.parse(req.body);
      expect(parsedBody).toEqual({
        to: '+919876543210',
        body: 'No from number test',
        channel: 'whatsapp',
      });
      expect(parsedBody).not.toHaveProperty('from');
    });

    it('handles unicode, Bengali/Hindi text, and emojis in body', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-unicode' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('key-unicode', '+15551234567');
      const unicodeText = 'ওষুধ পাওয়া গেছে 💊 আপনার প্রেসক্রিপশন তৈরি: Telma 40 & Ecosprin 75';
      await provider.sendText('+919876543210', unicodeText);

      const [, req] = mockFetch.mock.calls[0];
      const parsedBody = JSON.parse(req.body);
      expect(parsedBody.body).toBe(unicodeText);
    });

    it('throws descriptive error when HTTP response is not ok', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => '{"error":"invalid_recipient_number"}',
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('test-key', '+15551234567');
      await expect(provider.sendText('invalid-phone', 'test')).rejects.toThrow(
        'Dial sendText failed (400): {"error":"invalid_recipient_number"}'
      );
    });

    it('throws error when server responds with 500 internal error', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => 'Internal Server Error',
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('test-key');
      await expect(provider.sendText('+919876543210', 'test')).rejects.toThrow(
        'Dial sendText failed (500): Internal Server Error'
      );
    });
  });

  describe('sendInteractiveMessage', () => {
    it('formats message with quick reply bullets and delegates to sendText', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-interactive' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('interactive-key', '+15551234567');
      await provider.sendInteractiveMessage('+919876543210', 'Confirm reservation MED-1234?', [
        'CONFIRM',
        'CANNOT_FULFILL',
      ]);

      const [, req] = mockFetch.mock.calls[0];
      const parsedBody = JSON.parse(req.body);
      expect(parsedBody.to).toBe('+919876543210');
      expect(parsedBody.body).toBe(
        'Confirm reservation MED-1234?\n\nQuick reply options:\n• CONFIRM\n• CANNOT_FULFILL'
      );
      expect(parsedBody.channel).toBe('whatsapp');
      expect(parsedBody.from).toBe('+15551234567');
    });

    it('formats correctly when empty button array is passed', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-interactive-empty' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('interactive-key');
      await provider.sendInteractiveMessage('+919876543210', 'No buttons here', []);

      const [, req] = mockFetch.mock.calls[0];
      const parsedBody = JSON.parse(req.body);
      expect(parsedBody.body).toBe('No buttons here');
    });
  });

  describe('placeVoiceCall', () => {
    it('places voice call with instruction and fromNumber, returning api callId', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'dial-call-abc-123' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('voice-key', '+15559998888');
      const result = await provider.placeVoiceCall(
        '+919876543210',
        'You have a new medicine reservation MED-5678 pending confirmation.'
      );

      expect(mockFetch).toHaveBeenCalledWith('https://api.getdial.ai/v1/calls', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer voice-key',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: '+919876543210',
          instruction: 'You have a new medicine reservation MED-5678 pending confirmation.',
          from: '+15559998888',
        }),
        signal: expect.any(AbortSignal),
      });

      expect(result).toEqual({ callId: 'dial-call-abc-123' });
    });

    it('throws error when API response has no id', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('key-voice-fallback', '+1234567890');
      await expect(provider.placeVoiceCall('+919876543210', 'Alert instruction')).rejects.toThrow(
        'Dial API placeVoiceCall returned no call ID in response'
      );
    });

    it('omits from when fromNumber is not configured', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'call-no-from' }),
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('voice-key');
      await provider.placeVoiceCall('+919876543210', 'Alert without from');

      const [, req] = mockFetch.mock.calls[0];
      const parsedBody = JSON.parse(req.body);
      expect(parsedBody).toEqual({
        to: '+919876543210',
        instruction: 'Alert without from',
      });
      expect(parsedBody).not.toHaveProperty('from');
    });

    it('throws descriptive error when placeVoiceCall fails with 502 Bad Gateway', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        text: async () => 'Bad Gateway: Dial Voice Service Down',
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('voice-key', '+15559998888');
      await expect(
        provider.placeVoiceCall('+919876543210', 'Instruction')
      ).rejects.toThrow('Dial placeVoiceCall failed (502): Bad Gateway: Dial Voice Service Down');
    });

    it('throws descriptive error when placeVoiceCall fails with 401 Unauthorized', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => '{"message":"Invalid API Key"}',
      });
      globalThis.fetch = mockFetch;

      const provider = new DialMessagingProvider('bad-key');
      await expect(
        provider.placeVoiceCall('+919876543210', 'Instruction')
      ).rejects.toThrow('Dial placeVoiceCall failed (401): {"message":"Invalid API Key"}');
    });
  });
});
