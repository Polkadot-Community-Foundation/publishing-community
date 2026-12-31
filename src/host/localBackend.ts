// The Backend outside dot.li, for development on localhost. Same shapes, no network:
//   identity → the local test key, "signed in" as its placeholder name
//   product  → a fresh key for this page load
//   upload   → kept in this browser's localStorage (base64), keyed by blake2b-256 (like Bulletin)
// It signs the same v2 payload dot.li would, so verification is exercised for real.
import { blake2b } from '@noble/hashes/blake2.js';
import { sign } from '@scure/sr25519';
import { trace } from '../debugLog.ts';
import { bytesToHex } from '../envelope.ts';
import { PLACEHOLDER_BY_KEY } from '../identity.ts';
import { sessionKey, testKey, type SigningKey } from '../publish/signing.ts';
import type { Account, Backend } from './backend.ts';
import { fail, ok } from './problems.ts';

const STORAGE_PREFIX = 'publish-dev-blob:';
const OLD_TEXT_PREFIX = 'publish-dev-article:'; // earlier builds stored article text as is

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function createLocalBackend(): Promise<Backend> {
  trace('local', 'not inside dot.li: using local test keys and browser storage');
  const keys: Record<Account, SigningKey> = { identity: await testKey(), product: sessionKey() };
  const username = PLACEHOLDER_BY_KEY[keys.identity.publicKeyHex] ?? 'local.01';

  return {
    kind: 'local',
    productPublicKey: async () => ok(keys.product.publicKeyHex),
    username: async () => ok(username),
    login: async () => ok('AlreadyConnected' as const),
    ownerOf: async (name) => (name === username ? ok(keys.identity.publicKeyHex) : fail('notFound', `No local owner for “${name}”`)),
    namesOf: async (pk) => {
      const name = PLACEHOLDER_BY_KEY[pk.toLowerCase()];
      return ok(name ? { lite: name, full: null } : null);
    },
    primaryNameOf: async () => ok(null),
    async sign(account, publicKeyHex, payload) {
      const key = keys[account];
      if (key.publicKeyHex !== publicKeyHex) return fail('failed', `Local ${account} key is ${key.publicKeyHex}, not ${publicKeyHex}`);
      await delay(500);
      return ok(bytesToHex(sign(key.secretKey, payload)));
    },
    async upload(bytes) {
      await delay(700);
      const key = bytesToHex(blake2b(bytes, { dkLen: 32 }));
      try {
        localStorage.setItem(STORAGE_PREFIX + key, toBase64(bytes));
      } catch (e) {
        trace('local', 'localStorage write failed (the article still verifies; only reopening it fails)', String(e));
      }
      return ok(key);
    },
    // No chain in local development: the reader shows the icon grey.
    retention: async () => fail('unavailable', 'Local development mode has no Bulletin connection'),
    openApp: async (url) => void window.open(url, '_blank', 'noopener'),
    async fetch(hashHex) {
      const key = hashHex.toLowerCase();
      const stored = localStorage.getItem(STORAGE_PREFIX + key);
      if (stored !== null) return ok(fromBase64(stored));
      const text = localStorage.getItem(OLD_TEXT_PREFIX + key);
      return text === null
        ? fail('notFound', 'Not in this browser’s local storage (local development mode)')
        : ok(new TextEncoder().encode(text));
    },
  };
}
