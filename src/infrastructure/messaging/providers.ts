import {z} from 'zod';

export type Media = {body: Blob; mimeType: string};

export interface MessagingProvider {
  sendText(to: string, text: string): Promise<void>;
  sendInteractiveMessage(to: string, text: string, buttons: string[]): Promise<void>;
  // Ask the user to share a location pin (native WhatsApp request where supported, plain text otherwise).
  requestLocation(to: string, text: string): Promise<void>;
  placeVoiceCall?(to: string, instruction: string): Promise<{ callId: string }>;
  // Inbound media (voice note, prescription photo) by provider media id. Throws MediaTooLargeError above maxBytes.
  downloadMedia?(mediaId: string, maxBytes: number): Promise<Media>;
}

export class MediaTooLargeError extends Error {
  constructor() { super('Media too large'); }
}

const REQUEST_TIMEOUT_MS = 10_000;

// Meta limits count characters; slicing by code point avoids splitting surrogate pairs (emoji).
const clip = (text: string, max: number) => (text.length <= max ? text : Array.from(text).slice(0, max).join(''));

export class MockMessagingProvider implements MessagingProvider {
  messages: { to: string; text: string }[] = [];
  calls: { to: string; instruction: string }[] = [];
  async sendText(to: string, text: string) {
    this.messages.push({ to, text });
  }
  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    this.messages.push({ to, text: `${text}\n${buttons.join(' | ')}` });
  }
  async requestLocation(to: string, text: string) {
    this.messages.push({ to, text });
  }
  async placeVoiceCall(to: string, instruction: string) {
    this.calls.push({ to, instruction });
    return { callId: `mock-call-${Date.now()}` };
  }
  media = new Map<string, Media>();
  async downloadMedia(mediaId: string, maxBytes: number) {
    const media = this.media.get(mediaId);
    if (!media) throw new Error(`Mock media ${mediaId} not found`);
    if (media.body.size > maxBytes) throw new MediaTooLargeError();
    return media;
  }
}

const metaMedia = z.object({ url: z.string().url(), mime_type: z.string(), file_size: z.coerce.number().optional() });
// The access token is sent only to Meta's own media hosts, never to whatever URL the lookup returns.
const META_MEDIA_HOST = /(^|\.)(fbsbx\.com|facebook\.com|whatsapp\.net)$/;

type CloudReplyButton = { type: 'reply'; reply: { id: string; title: string } };

type CloudBody =
  | { to: string; type: 'text'; text: { body: string } }
  | {
      to: string;
      type: 'interactive';
      interactive:
        | { type: 'button'; body: { text: string }; action: { buttons: CloudReplyButton[] } }
        | { type: 'location_request_message'; body: { text: string }; action: { name: 'send_location' } };
    };

export class WhatsAppCloudProvider implements MessagingProvider {
  constructor(private readonly token: string, private readonly phoneNumberId: string) {}

  async sendText(to: string, text: string) {
    await this.post('sendText', { to, type: 'text', text: { body: clip(text, 4096) } });
  }

  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    if (buttons.length === 0) return this.sendText(to, text);
    // Reply buttons allow at most 3 options; longer lists fall back to plain text.
    if (buttons.length > 3) return this.sendText(to, `${text}\n${buttons.join(' | ')}`);
    const replyButtons = buttons.map((button): CloudReplyButton => ({
      type: 'reply',
      reply: { id: clip(button, 256), title: clip(button, 20) },
    }));
    await this.post('sendInteractiveMessage', {
      to,
      type: 'interactive',
      interactive: { type: 'button', body: { text: clip(text, 1024) }, action: { buttons: replyButtons } },
    });
  }

  async requestLocation(to: string, text: string) {
    await this.post('requestLocation', {
      to,
      type: 'interactive',
      interactive: {
        type: 'location_request_message',
        body: { text: clip(text, 1024) },
        action: { name: 'send_location' },
      },
    });
  }

  async downloadMedia(mediaId: string, maxBytes: number): Promise<Media> {
    const auth = { Authorization: `Bearer ${this.token}` };
    const lookup = await fetch(`https://graph.facebook.com/v22.0/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!lookup.ok) throw new Error(`WhatsApp media lookup failed (${lookup.status})`);
    const info = metaMedia.parse(await lookup.json());
    const url = new URL(info.url);
    if (url.protocol !== 'https:' || !META_MEDIA_HOST.test(url.hostname)) throw new Error('WhatsApp media URL is not on a Meta host');
    if (info.file_size !== undefined && info.file_size > maxBytes) throw new MediaTooLargeError();
    // redirect: 'error' keeps the token from following a redirect off Meta's hosts.
    const res = await fetch(url, { headers: auth, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`WhatsApp media download failed (${res.status})`);
    if (Number(res.headers.get('content-length') ?? 0) > maxBytes) throw new MediaTooLargeError();
    const body = await res.blob();
    if (body.size > maxBytes) throw new MediaTooLargeError();
    return { body, mimeType: info.mime_type };
  }

  private async post(operation: string, message: CloudBody) {
    const res = await fetch(`https://graph.facebook.com/v22.0/${this.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...message }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`WhatsApp ${operation} failed (${res.status}): ${await res.text()}`);
  }
}

type DialMessagePayload = { to: string; body: string; channel: 'whatsapp'; from?: string };
type DialCallPayload = { to: string; instruction: string; from?: string };

export class DialMessagingProvider implements MessagingProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fromNumber?: string,
    private readonly baseUrl: string = 'https://api.getdial.ai'
  ) {}
  async sendText(to: string, text: string) {
    const payload: DialMessagePayload = { to, body: text, channel: 'whatsapp' };
    if (this.fromNumber) payload.from = this.fromNumber;
    await this.post('/v1/messages', payload, 'sendText');
  }
  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    if (!buttons.length) return this.sendText(to, text);
    const formatted = `${text}\n\nQuick reply options:\n${buttons.map(b => `• ${b}`).join('\n')}`;
    return this.sendText(to, formatted);
  }
  async requestLocation(to: string, text: string) {
    return this.sendText(to, `${text}
Or type coordinates like: 22.5726, 88.3639`);
  }
  async placeVoiceCall(to: string, instruction: string) {
    const payload: DialCallPayload = { to, instruction };
    if (this.fromNumber) payload.from = this.fromNumber;
    const res = await this.post('/v1/calls', payload, 'placeVoiceCall');
    const data: unknown = await res.json();
    const id = typeof data === 'object' && data !== null && 'id' in data ? data.id : undefined;
    if (typeof id !== 'string' || !id) {
      throw new Error('Dial API placeVoiceCall returned no call ID in response');
    }
    return { callId: id };
  }
  private async post(path: string, payload: DialMessagePayload | DialCallPayload, operation: string) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Dial ${operation} failed (${res.status}): ${await res.text()}`);
    return res;
  }
}
