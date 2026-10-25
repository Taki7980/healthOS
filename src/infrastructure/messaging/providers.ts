export interface MessagingProvider {
  sendText(to: string, text: string): Promise<void>;
  sendInteractiveMessage(to: string, text: string, buttons: string[]): Promise<void>;
  placeVoiceCall?(to: string, instruction: string): Promise<{ callId: string }>;
}
export class MockMessagingProvider implements MessagingProvider {
  messages: { to: string; text: string }[] = [];
  calls: { to: string; instruction: string }[] = [];
  async sendText(to: string, text: string) {
    this.messages.push({ to, text });
  }
  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    this.messages.push({ to, text: `${text}\n${buttons.join(' | ')}` });
  }
  async placeVoiceCall(to: string, instruction: string) {
    this.calls.push({ to, instruction });
    return { callId: `mock-call-${Date.now()}` };
  }
}
export class WhatsAppCloudProvider implements MessagingProvider {
  constructor(private readonly token: string, private readonly phoneNumberId: string) {}
  async sendText(to: string, text: string) {
    const r = await fetch(`https://graph.facebook.com/v22.0/${this.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
    });
    if (!r.ok) throw new Error(`WhatsApp ${r.status}`);
  }
  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    return this.sendText(to, `${text}\n${buttons.join(' | ')}`);
  }
}
export class DialMessagingProvider implements MessagingProvider {
  constructor(
    private readonly apiKey: string,
    private readonly fromNumber?: string,
    private readonly baseUrl: string = 'https://api.getdial.ai'
  ) {}
  async sendText(to: string, text: string) {
    const payload: Record<string, any> = {
      to,
      body: text,
      channel: 'whatsapp',
    };
    if (this.fromNumber) payload.from = this.fromNumber;
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Dial sendText failed (${res.status}): ${errText}`);
    }
  }
  async sendInteractiveMessage(to: string, text: string, buttons: string[]) {
    if (!buttons.length) return this.sendText(to, text);
    const formatted = `${text}\n\nQuick reply options:\n${buttons.map(b => `• ${b}`).join('\n')}`;
    return this.sendText(to, formatted);
  }
  async placeVoiceCall(to: string, instruction: string) {
    const payload: Record<string, any> = {
      to,
      instruction,
    };
    if (this.fromNumber) payload.from = this.fromNumber;
    const res = await fetch(`${this.baseUrl}/v1/calls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Dial placeVoiceCall failed (${res.status}): ${errText}`);
    }
    const data = await res.json() as { id?: string };
    if (!data.id) {
      throw new Error('Dial API placeVoiceCall returned no call ID in response');
    }
    return { callId: data.id };
  }
}
