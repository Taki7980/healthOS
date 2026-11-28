import {z} from 'zod';

// languageCode: BCP-47 as the provider reports it ("bn-IN", "od-IN"), when it detected one.
export type SpeechText = {text: string; languageCode?: string};

export interface SpeechProvider {
  // Voice note to English text, plus the language that was spoken.
  transcribe(audio: Blob): Promise<SpeechText>;
  // Indic-script text to Latin script, so it can match the (Latin) medicine catalog.
  romanize(text: string): Promise<SpeechText>;
}

const SARVAM_URL = 'https://api.sarvam.ai';
const REQUEST_TIMEOUT_MS = 15_000;
const sttResponse = z.object({transcript: z.string(), language_code: z.string().nullish()});
const transliterateResponse = z.object({transliterated_text: z.string(), source_language_code: z.string().nullish()});

// Sarvam AI (Indian languages). Docs: https://docs.sarvam.ai (speech-to-text, transliterate).
export class SarvamSpeechProvider implements SpeechProvider {
  constructor(private readonly apiKey: string) {}

  async transcribe(audio: Blob): Promise<SpeechText> {
    const form = new FormData();
    form.append('file', audio, 'voice-note.ogg');
    form.append('model', 'saaras:v4');
    // translate: brand names survive as written, and the rest becomes English the medicine matcher can scan.
    form.append('mode', 'translate');
    form.append('language_code', 'unknown');
    const data = sttResponse.parse(await this.call('/speech-to-text', form));
    return {text: data.transcript, languageCode: data.language_code ?? undefined};
  }

  async romanize(text: string): Promise<SpeechText> {
    const body = JSON.stringify({input: text, source_language_code: 'auto', target_language_code: 'en-IN'});
    const data = transliterateResponse.parse(await this.call('/transliterate', body));
    return {text: data.transliterated_text, languageCode: data.source_language_code ?? undefined};
  }

  private async call(path: string, body: FormData | string): Promise<unknown> {
    const res = await fetch(`${SARVAM_URL}${path}`, {
      method: 'POST',
      headers: {'api-subscription-key': this.apiKey, ...(typeof body === 'string' ? {'Content-Type': 'application/json'} : {})},
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // Status only: the response body can echo customer health text.
    if (!res.ok) throw new Error(`Sarvam ${path} failed (${res.status})`);
    return res.json();
  }
}

// Tests/dev: returns the configured transcript; romanize looks text up in a fixed table.
export class MockSpeechProvider implements SpeechProvider {
  received: Blob[] = [];
  constructor(public transcript: SpeechText = {text: ''}, private readonly romanized: Record<string, SpeechText> = {}) {}
  async transcribe(audio: Blob) {
    this.received.push(audio);
    return this.transcript;
  }
  async romanize(text: string) {
    return this.romanized[text] ?? {text};
  }
}
