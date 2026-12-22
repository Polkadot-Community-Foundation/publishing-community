// Article ids. dot.li stores an upload under the blake2b-256 hash of its bytes; the share link
// carries that hash as a CIDv1 (raw codec, blake2b-256 multihash, base32 "b…"), the same form
// dot.li and bulletin-deploy use. Pure functions, no I/O.
import { bytesToHex, hexToBytes } from './envelope.ts';

const CID_VERSION = 0x01;
const RAW_CODEC = 0x55;
/** Multihash code for blake2b-256 (0xb220), as an unsigned varint. */
const BLAKE2B_256_VARINT = [0xa0, 0xe4, 0x02];
const DIGEST_LENGTH = 32;
const PREFIX = [CID_VERSION, RAW_CODEC, ...BLAKE2B_256_VARINT, DIGEST_LENGTH];
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Uint8Array | null {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    const v = BASE32.indexOf(ch);
    if (v === -1) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** "0x<64 hex>" (the key dot.li returns for an upload) → "b…" CID string. */
export function cidFromHash(hashHex: string): string {
  const digest = hexToBytes(hashHex, DIGEST_LENGTH, 'hash');
  return 'b' + base32Encode(new Uint8Array([...PREFIX, ...digest]));
}

/** "b…" CID string → "0x<64 hex>" blake2b-256 hash, or null if it isn't a raw blake2b-256 CIDv1. */
export function hashFromCid(cid: string): string | null {
  if (!cid.startsWith('b')) return null;
  const bytes = base32Decode(cid.slice(1));
  if (!bytes || bytes.length !== PREFIX.length + DIGEST_LENGTH) return null;
  if (!PREFIX.every((b, i) => bytes[i] === b)) return null;
  return bytesToHex(bytes.slice(PREFIX.length));
}

/** Quick shape check for routing: does this look like one of our article CIDs? */
export function looksLikeCid(id: string): boolean {
  return hashFromCid(id) !== null;
}
