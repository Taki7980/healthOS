import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { verifyMetaSignature, verifyDialSignature } from '../../src/infrastructure/messaging/signatures.js';

const hmacHex = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('hex');

describe('verifyMetaSignature', () => {
  const body = '{"entry":[]}';
  const secret = 'app-secret';
  const header = `sha256=${hmacHex(secret, body)}`;

  it('accepts a valid signature', () => {
    expect(verifyMetaSignature(body, header, secret)).toBe(true);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyMetaSignature(body, header, 'other-secret')).toBe(false);
  });

  it('rejects a header without the sha256= prefix', () => {
    expect(verifyMetaSignature(body, hmacHex(secret, body), secret)).toBe(false);
  });

  it('rejects a tampered body', () => {
    expect(verifyMetaSignature('{"entry":[1]}', header, secret)).toBe(false);
  });

  it('rejects a truncated signature', () => {
    expect(verifyMetaSignature(body, header.slice(0, -2), secret)).toBe(false);
  });

  it('rejects non-hex characters of the right length', () => {
    expect(verifyMetaSignature(body, `sha256=${'z'.repeat(64)}`, secret)).toBe(false);
  });

  it('rejects an undefined body or header', () => {
    expect(verifyMetaSignature(undefined, header, secret)).toBe(false);
    expect(verifyMetaSignature(body, undefined, secret)).toBe(false);
  });
});

describe('verifyDialSignature', () => {
  const body = '{"to":"+919876543210"}';
  const secret = 'dial-secret';
  const nowMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const nowSec = nowMs / 1000;

  const signedHeader = (ts: number, payloadBody = body, key = secret) =>
    `t=${ts},v1=${hmacHex(key, `${ts}.${payloadBody}`)}`;

  it('accepts the t=,v1= header format', () => {
    expect(verifyDialSignature(body, signedHeader(nowSec), undefined, secret, nowMs)).toBe(true);
  });

  it('accepts the bare hex header with X-Dial-Timestamp', () => {
    const hex = hmacHex(secret, `${nowSec}.${body}`);
    expect(verifyDialSignature(body, hex, String(nowSec), secret, nowMs)).toBe(true);
  });

  it('tolerates spaces around the parts and uppercase hex', () => {
    const hex = hmacHex(secret, `${nowSec}.${body}`).toUpperCase();
    expect(verifyDialSignature(body, `t=${nowSec}, v1=${hex}`, undefined, secret, nowMs)).toBe(true);
  });

  it('rejects a timestamp exactly 300 s in the past', () => {
    expect(verifyDialSignature(body, signedHeader(nowSec - 300), undefined, secret, nowMs)).toBe(false);
  });

  it('rejects a timestamp 300 s in the future', () => {
    expect(verifyDialSignature(body, signedHeader(nowSec + 300), undefined, secret, nowMs)).toBe(false);
  });

  it('accepts a timestamp 299 s in the past or future', () => {
    expect(verifyDialSignature(body, signedHeader(nowSec - 299), undefined, secret, nowMs)).toBe(true);
    expect(verifyDialSignature(body, signedHeader(nowSec + 299), undefined, secret, nowMs)).toBe(true);
  });

  it('rejects a non-numeric timestamp', () => {
    const hex = hmacHex(secret, `abc.${body}`);
    expect(verifyDialSignature(body, `t=abc,v1=${hex}`, undefined, secret, nowMs)).toBe(false);
    expect(verifyDialSignature(body, hex, 'abc', secret, nowMs)).toBe(false);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyDialSignature(body, signedHeader(nowSec, body, 'other'), undefined, secret, nowMs)).toBe(false);
  });

  it('rejects a tampered body', () => {
    expect(verifyDialSignature('{"to":"+1"}', signedHeader(nowSec), undefined, secret, nowMs)).toBe(false);
  });

  it('rejects a missing signature or body', () => {
    expect(verifyDialSignature(body, undefined, String(nowSec), secret, nowMs)).toBe(false);
    expect(verifyDialSignature(undefined, signedHeader(nowSec), undefined, secret, nowMs)).toBe(false);
  });
});
