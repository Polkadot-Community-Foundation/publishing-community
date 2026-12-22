// Signing for the publish utility and tools/sign-fixtures.ts. NOT imported by the reader.
// Produces V1 envelopes exactly as the reader verifies them (see src/envelope.ts).
import { getPublicKey, secretFromSeed, sign } from '@scure/sr25519';
import { buildSignedMessage, bytesToHex, openEnvelope, type Envelope } from '../envelope.ts';

/** Public, fixed label: the local test key is NOT secret and must never sign real articles. */
export const TEST_SEED_LABEL = 'publish-reader LOCAL TEST KEY v1 — do not use for real articles';

export interface SigningKey {
  kind: 'test' | 'session';
  secretKey: Uint8Array;
  publicKey: Uint8Array;
  publicKeyHex: string;
}

function fromSeed(kind: SigningKey['kind'], seed: Uint8Array): SigningKey {
  const secretKey = secretFromSeed(seed);
  const publicKey = getPublicKey(secretKey);
  return { kind, secretKey, publicKey, publicKeyHex: bytesToHex(publicKey) };
}

/** The shared local test key (seed = SHA-256 of TEST_SEED_LABEL). Same key as the fixtures. */
export async function testKey(): Promise<SigningKey> {
  const seed = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(TEST_SEED_LABEL));
  return fromSeed('test', new Uint8Array(seed));
}

/** A fresh random key that lives only in memory (lost on reload). */
export function sessionKey(): SigningKey {
  return fromSeed('session', crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Sign markdown exactly as given (no normalization) into a V1 envelope, then verify the
 * result through the reader's own parser so a bad envelope can never be produced.
 */
export function createEnvelope(key: SigningKey, markdown: string): Envelope {
  const signature = sign(key.secretKey, buildSignedMessage(key.publicKey, markdown));
  const env: Envelope = {
    version: 1,
    algorithm: 'sr25519',
    publicKey: key.publicKeyHex,
    markdown,
    signature: bytesToHex(signature),
  };
  return openEnvelope(envelopeToJson(env));
}

/** The file format the reader fetches: pretty-printed, trailing newline. */
export function envelopeToJson(env: Envelope): string {
  return JSON.stringify(env, null, 2) + '\n';
}
