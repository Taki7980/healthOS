import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaTooLargeError, WhatsAppCloudProvider } from '../../src/infrastructure/messaging/providers.js';
import { SarvamSpeechProvider } from '../../src/infrastructure/speech/speech.js';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

describe('WhatsAppCloudProvider.downloadMedia', () => {
  const provider = new WhatsAppCloudProvider('cloud-token', '1088001');
  const lookupThen = (url: string, download: Response, fileSize?: number) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ url, mime_type: 'image/jpeg', ...(fileSize === undefined ? {} : { file_size: fileSize }) }))
      .mockResolvedValueOnce(download);
    globalThis.fetch = fetchMock;
    return fetchMock;
  };

  it('looks the media up, then downloads it from the Meta host with the token and no redirects', async () => {
    const fetchMock = lookupThen('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', new Response(new Uint8Array([1, 2, 3])));
    const media = await provider.downloadMedia('media/1', 100);
    expect(media.mimeType).toBe('image/jpeg');
    expect(new Uint8Array(await media.body.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetchMock.mock.calls[0][0]).toBe('https://graph.facebook.com/v22.0/media%2F1');
    const [url, init] = fetchMock.mock.calls[1];
    expect(String(url)).toContain('lookaside.fbsbx.com');
    expect(init).toMatchObject({ headers: { Authorization: 'Bearer cloud-token' }, redirect: 'error' });
  });

  it('never sends the token to a non-Meta or non-https URL', async () => {
    for (const url of ['https://evil.example/x', 'https://evilfbsbx.com/x', 'http://lookaside.fbsbx.com/x']) {
      const fetchMock = lookupThen(url, new Response('x'));
      await expect(provider.downloadMedia('m1', 100)).rejects.toThrow('not on a Meta host');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses media over the cap, before or after download', async () => {
    lookupThen('https://lookaside.fbsbx.com/x', new Response('x'), 101);
    await expect(provider.downloadMedia('m1', 100)).rejects.toBeInstanceOf(MediaTooLargeError);
    lookupThen('https://lookaside.fbsbx.com/x', new Response(new Uint8Array(101)));
    await expect(provider.downloadMedia('m1', 100)).rejects.toBeInstanceOf(MediaTooLargeError);
  });
});

describe('SarvamSpeechProvider', () => {
  const provider = new SarvamSpeechProvider('sarvam-key');

  it('sends the voice note for auto-detected translation and returns the text and language', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ request_id: 'r', transcript: 'I need Telma 40', language_code: 'bn-IN', language_probability: 0.9 }));
    globalThis.fetch = fetchMock;
    expect(await provider.transcribe(new Blob([new Uint8Array(4)]))).toEqual({ text: 'I need Telma 40', languageCode: 'bn-IN' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.sarvam.ai/speech-to-text');
    expect(init.headers).toEqual({ 'api-subscription-key': 'sarvam-key' });
    const form: FormData = init.body;
    expect([form.get('model'), form.get('mode'), form.get('language_code')]).toEqual(['saaras:v4', 'translate', 'unknown']);
    expect(form.get('file')).toBeInstanceOf(Blob);
  });

  it('romanizes Indic text, and reports failures by status only', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(json({ transliterated_text: 'telma 40', source_language_code: 'bn-IN' }));
    expect(await provider.romanize('টেলমা ৪০')).toEqual({ text: 'telma 40', languageCode: 'bn-IN' });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('patient said: chest pain', { status: 500 }));
    await expect(provider.romanize('x')).rejects.toThrow(/^Sarvam \/transliterate failed \(500\)$/);
  });
});
