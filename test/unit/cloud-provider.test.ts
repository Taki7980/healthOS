import { describe, it, expect, vi, afterEach } from 'vitest';
import { WhatsAppCloudProvider } from '../../src/infrastructure/messaging/providers.js';

const okResponse = () => ({ ok: true, status: 200, text: async () => '{}' });

describe('WhatsAppCloudProvider', () => {
  const originalFetch = globalThis.fetch;
  const provider = new WhatsAppCloudProvider('cloud-token', '1088001');

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const mockFetchOk = () => {
    const mockFetch = vi.fn().mockResolvedValue(okResponse());
    globalThis.fetch = mockFetch;
    return mockFetch;
  };

  const sentBody = (mockFetch: ReturnType<typeof mockFetchOk>) => JSON.parse(mockFetch.mock.calls[0][1].body);

  describe('request shape', () => {
    it('posts to the v22.0 messages endpoint with bearer auth and a timeout signal', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendText('919876543210', 'hi');

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe('https://graph.facebook.com/v22.0/1088001/messages');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ Authorization: 'Bearer cloud-token', 'Content-Type': 'application/json' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('sendText', () => {
    it('sends a text payload', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendText('919876543210', 'Your medicine is ready');

      expect(sentBody(mockFetch)).toEqual({
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'text',
        text: { body: 'Your medicine is ready' },
      });
    });

    it('truncates the body to 4096 characters without splitting emoji', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendText('919876543210', '💊'.repeat(5000));

      const body = sentBody(mockFetch).text.body;
      expect(Array.from(body)).toHaveLength(4096);
      expect(body).toBe('💊'.repeat(4096));
    });

    it('throws with status and response body when Graph API rejects', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => '{"error":{"message":"Invalid parameter"}}',
      });

      await expect(provider.sendText('bad', 'hi')).rejects.toThrow(
        'WhatsApp sendText failed (400): {"error":{"message":"Invalid parameter"}}'
      );
    });
  });

  describe('sendInteractiveMessage', () => {
    it('sends a reply-button message for 1-3 buttons', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendInteractiveMessage('919876543210', 'Confirm MED-1234?', ['CONFIRM', 'CANNOT_FULFILL']);

      expect(sentBody(mockFetch)).toEqual({
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: 'Confirm MED-1234?' },
          action: {
            buttons: [
              { type: 'reply', reply: { id: 'CONFIRM', title: 'CONFIRM' } },
              { type: 'reply', reply: { id: 'CANNOT_FULFILL', title: 'CANNOT_FULFILL' } },
            ],
          },
        },
      });
    });

    it('truncates button titles to 20 characters but keeps the full id', async () => {
      const mockFetch = mockFetchOk();
      const longButton = 'Yes, I can fulfil the full order today';
      await provider.sendInteractiveMessage('919876543210', 'Pick', [longButton]);

      const [button] = sentBody(mockFetch).interactive.action.buttons;
      expect(button.reply.title).toBe(longButton.slice(0, 20));
      expect(button.reply.id).toBe(longButton);
    });

    it('falls back to a text message listing options when there are more than 3 buttons', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendInteractiveMessage('919876543210', 'Pick one', ['A', 'B', 'C', 'D']);

      expect(sentBody(mockFetch)).toEqual({
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'text',
        text: { body: 'Pick one\nA | B | C | D' },
      });
    });

    it('sends plain text when there are no buttons', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendInteractiveMessage('919876543210', 'Just text', []);

      expect(sentBody(mockFetch)).toEqual({
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'text',
        text: { body: 'Just text' },
      });
    });

    it('truncates the interactive body to 1024 characters', async () => {
      const mockFetch = mockFetchOk();
      await provider.sendInteractiveMessage('919876543210', 'x'.repeat(2000), ['OK']);

      expect(sentBody(mockFetch).interactive.body.text).toHaveLength(1024);
    });
  });

  describe('requestLocation', () => {
    it('sends a native location request message', async () => {
      const mockFetch = mockFetchOk();
      await provider.requestLocation('919876543210', 'Share your location');

      expect(sentBody(mockFetch)).toEqual({
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'interactive',
        interactive: {
          type: 'location_request_message',
          body: { text: 'Share your location' },
          action: { name: 'send_location' },
        },
      });
    });

    it('throws with status when the location request is rejected', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'Unauthorized' });

      await expect(provider.requestLocation('919876543210', 'Share')).rejects.toThrow(
        'WhatsApp requestLocation failed (401): Unauthorized'
      );
    });
  });
});
