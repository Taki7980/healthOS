import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_SKEW_SECONDS = 300;
const HEX_BYTES = /^(?:[0-9a-f]{2})+$/i;
const UNIX_SECONDS = /^\d+$/;

// Lengths must match before timingSafeEqual; the regex rejects odd-length or non-hex input that Buffer.from would silently truncate.
const safeHexEqual = (givenHex: string, expectedHex: string) =>
  HEX_BYTES.test(givenHex) &&
  givenHex.length === expectedHex.length &&
  timingSafeEqual(Buffer.from(givenHex, 'hex'), Buffer.from(expectedHex, 'hex'));

// Meta sends only `X-Hub-Signature-256: sha256=<hex>` (HMAC of raw body with app secret); there is no timestamp header.
export function verifyMetaSignature(rawBody: string | undefined, signatureHeader: string | undefined, appSecret: string): boolean {
  if (typeof rawBody !== 'string' || !signatureHeader?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeHexEqual(signatureHeader.slice('sha256='.length), expected);
}

// Dial: `X-Dial-Signature: t=<unix>,v1=<hex>` or bare `<hex>` with `X-Dial-Timestamp`. HMAC over `${t}.${rawBody}`.
export function verifiedDialSignature(
  rawBody: string | undefined,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  secret: string,
  nowMs = Date.now()
): string | undefined {
  if (!signatureHeader || typeof rawBody !== 'string') return undefined;
  let timestamp: string | undefined;
  let signatureHex: string | undefined;
  if (signatureHeader.includes('=')) {
    const parts = new Map<string, string>();
    for (const part of signatureHeader.split(',')) {
      const eq = part.indexOf('=');
      if (eq > 0) parts.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
    timestamp = parts.get('t');
    signatureHex = parts.get('v1');
  } else {
    timestamp = timestampHeader?.trim();
    signatureHex = signatureHeader.trim();
  }
  if (!signatureHex || !timestamp || !UNIX_SECONDS.test(timestamp)) return undefined;
  const skewSeconds = Math.abs(nowMs / 1000 - Number(timestamp));
  if (skewSeconds >= MAX_SKEW_SECONDS) return undefined;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return safeHexEqual(signatureHex, expected) ? expected : undefined;
}

export const verifyDialSignature = (...args: Parameters<typeof verifiedDialSignature>): boolean =>
  verifiedDialSignature(...args) !== undefined;
