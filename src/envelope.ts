// Envelope parsing and sr25519 verification for Publish articles.
// This module verifies only. Signing lives in src/publish/signing.ts (local keys) and
// src/host/ (dot.li signs v2 payloads built by v2SigningPayload).
import { blake2b } from '@noble/hashes/blake2.js';
import { verify } from '@scure/sr25519';

export const SUPPORTED_VERSIONS = [1, 2] as const;
export const SUPPORTED_ALGORITHM = 'sr25519';
/** Domain-separation prefix for V1. The trailing \0 is a single zero byte. */
export const V1_DOMAIN = 'publish.dot/article/v1/sr25519\0';
/** Domain-separation prefix for V2. The trailing \0 is a single zero byte. */
export const V2_DOMAIN = 'publish.dot/article/v2/sr25519\0';
/** Substrate's raw-signing watermark. dot.li (and Polkadot wallets) sign `<Bytes>` + data + `</Bytes>`. */
export const BYTES_OPEN = '<Bytes>';
export const BYTES_CLOSE = '</Bytes>';

const ENVELOPE_FIELDS = ['version', 'algorithm', 'publicKey', 'markdown', 'signature'] as const;

export interface Envelope {
  version: 1 | 2;
  algorithm: 'sr25519';
  /** 0x-prefixed hex, 32 bytes. */
  publicKey: string;
  markdown: string;
  /** 0x-prefixed hex, 64 bytes. */
  signature: string;
}

export type ReaderErrorKind =
  | 'unknown-article'
  | 'fetch-failed'
  | 'malformed-json'
  | 'invalid-envelope'
  | 'unsupported-version'
  | 'unsupported-algorithm'
  | 'bad-signature';

export class ReaderError extends Error {
  readonly kind: ReaderErrorKind;
  readonly detail?: string;
  constructor(kind: ReaderErrorKind, message: string, detail?: string) {
    super(message);
    this.name = 'ReaderError';
    this.kind = kind;
    this.detail = detail;
  }
}

export function hexToBytes(hex: string, expectedLength: number, field: string): Uint8Array {
  const re = new RegExp(`^0x[0-9a-fA-F]{${expectedLength * 2}}$`);
  if (!re.test(hex)) {
    throw new ReaderError(
      'invalid-envelope',
      `The “${field}” field isn’t a valid ${expectedLength}-byte hex value.`,
      `Expected "0x" followed by ${expectedLength * 2} hex characters.`,
    );
  }
  const out = new Uint8Array(expectedLength);
  for (let i = 0; i < expectedLength; i++) {
    out[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = '0x';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/**
 * V1 signed message:
 *   UTF8("publish.dot/article/v1/sr25519\0") || publicKey (32 bytes) || UTF8(markdown)
 * The markdown is encoded exactly as given: no normalization, no trimming.
 */
export function buildSignedMessage(publicKey: Uint8Array, markdown: string): Uint8Array {
  if (publicKey.length !== 32) throw new Error('publicKey must be 32 bytes');
  const enc = new TextEncoder();
  const domain = enc.encode(V1_DOMAIN);
  const body = enc.encode(markdown);
  const msg = new Uint8Array(domain.length + 32 + body.length);
  msg.set(domain, 0);
  msg.set(publicKey, domain.length);
  msg.set(body, domain.length + 32);
  return msg;
}

/** blake2b-256 of the Markdown's UTF-8 bytes: what a V2 signature commits to. */
export function markdownHash(markdown: string): Uint8Array {
  return blake2b(new TextEncoder().encode(markdown), { dkLen: 32 });
}

/** Wrap bytes as `<Bytes>…</Bytes>`; bytes that are already wrapped are returned unchanged (as the host does). */
export function wrapBytes(data: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  const open = enc.encode(BYTES_OPEN);
  const close = enc.encode(BYTES_CLOSE);
  if (isWrapped(data)) return data;
  const out = new Uint8Array(open.length + data.length + close.length);
  out.set(open, 0);
  out.set(data, open.length);
  out.set(close, open.length + data.length);
  return out;
}

export function isWrapped(data: Uint8Array): boolean {
  const enc = new TextEncoder();
  const open = enc.encode(BYTES_OPEN);
  const close = enc.encode(BYTES_CLOSE);
  if (data.length < open.length + close.length) return false;
  const startsWith = open.every((b, i) => data[i] === b);
  const endsWith = close.every((b, i) => data[data.length - close.length + i] === b);
  return startsWith && endsWith;
}

/**
 * V2 signed message (what the key actually signs):
 *   "<Bytes>" || UTF8("publish.dot/article/v2/sr25519\0") || publicKey (32) || blake2b-256(UTF8(markdown)) || "</Bytes>"
 * It is the payload sent to dot.li, already wrapped, so the result doesn't depend on whether
 * a host wraps raw payloads (dot.li skips wrapping bytes that are already wrapped).
 * The markdown is hashed exactly as given: no normalization, no trimming.
 */
export function v2SigningPayload(publicKey: Uint8Array, markdown: string): Uint8Array {
  if (publicKey.length !== 32) throw new Error('publicKey must be 32 bytes');
  const domain = new TextEncoder().encode(V2_DOMAIN);
  const inner = new Uint8Array(domain.length + 32 + 32);
  inner.set(domain, 0);
  inner.set(publicKey, domain.length);
  inner.set(markdownHash(markdown), domain.length + 32);
  return wrapBytes(inner);
}

/** The exact bytes an envelope's signature must verify against, for its version. */
export function signedMessageFor(version: Envelope['version'], publicKey: Uint8Array, markdown: string): Uint8Array {
  return version === 1 ? buildSignedMessage(publicKey, markdown) : v2SigningPayload(publicKey, markdown);
}

/** Parse and structurally validate an envelope. Does not check the signature. */
export function parseEnvelope(text: string): Envelope {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new ReaderError(
      'malformed-json',
      'The article file isn’t valid JSON.',
      e instanceof Error ? e.message : String(e),
    );
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new ReaderError('invalid-envelope', 'The article file isn’t an envelope object.');
  }
  const obj = data as Record<string, unknown>;

  // Version first: a future version may legitimately have different fields.
  if (!('version' in obj)) {
    throw new ReaderError('invalid-envelope', 'The envelope has no “version” field.');
  }
  if (!(SUPPORTED_VERSIONS as readonly unknown[]).includes(obj.version)) {
    throw new ReaderError(
      'unsupported-version',
      `This article uses envelope version ${JSON.stringify(obj.version)}, which this reader doesn’t support.`,
      `Supported versions: ${SUPPORTED_VERSIONS.join(', ')}.`,
    );
  }

  const keys = Object.keys(obj);
  const missing = ENVELOPE_FIELDS.filter((f) => !(f in obj));
  const extra = keys.filter((k) => !(ENVELOPE_FIELDS as readonly string[]).includes(k));
  if (missing.length || extra.length) {
    const parts: string[] = [];
    if (missing.length) parts.push(`missing: ${missing.join(', ')}`);
    if (extra.length) parts.push(`unexpected: ${extra.join(', ')}`);
    throw new ReaderError(
      'invalid-envelope',
      'The envelope doesn’t have the five expected fields.',
      parts.join('; '),
    );
  }

  if (obj.algorithm !== SUPPORTED_ALGORITHM) {
    throw new ReaderError(
      'unsupported-algorithm',
      `This article is signed with ${JSON.stringify(obj.algorithm)}, which this reader doesn’t support.`,
      `Supported algorithm: ${SUPPORTED_ALGORITHM}.`,
    );
  }
  for (const f of ['publicKey', 'markdown', 'signature'] as const) {
    if (typeof obj[f] !== 'string') {
      throw new ReaderError('invalid-envelope', `The “${f}” field must be a string.`);
    }
  }
  // Validate encodings now so errors are specific.
  hexToBytes(obj.publicKey as string, 32, 'publicKey');
  hexToBytes(obj.signature as string, 64, 'signature');

  return obj as unknown as Envelope;
}

/** Returns true only if the signature is valid for this exact markdown and key. */
export function verifyEnvelope(env: Envelope): boolean {
  const pk = hexToBytes(env.publicKey, 32, 'publicKey');
  const sig = hexToBytes(env.signature, 64, 'signature');
  try {
    return verify(signedMessageFor(env.version, pk, env.markdown), sig, pk);
  } catch {
    // Invalid curve points etc. are verification failures, not crashes.
    return false;
  }
}

/** Parse + verify. Throws ReaderError on any failure; never returns unverified text. */
export function openEnvelope(text: string): Envelope {
  const env = parseEnvelope(text);
  if (!verifyEnvelope(env)) {
    throw new ReaderError(
      'bad-signature',
      'Signature check failed, so the article isn’t shown.',
      `The text doesn’t match the signature for key ${env.publicKey}. It may have been altered after signing.`,
    );
  }
  return env;
}
