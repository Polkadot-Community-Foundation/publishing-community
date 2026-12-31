// dotNS names, from Asset Hub. Pure helpers only; the chain reads are in src/host/truapiBackend.ts.
//
// Usernames, stored by the dotNS gateway pallet:
//   DotnsGateway.AccountNames[account]   → { lite: { label, chat }?, full: { label, chat }? }
//                                          (what the Polkadot Android app reads)
//   DotnsGateway.LiteLabelOwner[label]   → owner account of a lite username like "alice.01"
//                                          (what dot.li's TruAPI core reads)
//
// Primary names, for accounts that bought a name but have no username:
//   DotnsReverseResolver.nameOf(address)  → "mycoolname.dot", or "" if the account hasn't set one.
//                                          The contract answers only while the account owns the name.
import { keccak_256 } from '@noble/hashes/sha3.js';

export interface AccountNames {
  lite: string | null;
  full: string | null;
}

/** "alice.01": letters, a dot, digits. Full usernames have no dot. */
export function isLiteUsername(name: string): boolean {
  return /^[a-z]+\.\d+$/.test(name);
}

/** What readers see: the full username if there is one, else the lite one. */
export function displayName(names: AccountNames | null): string | null {
  return names?.full ?? names?.lite ?? null;
}

/** A label as the chain client hands it back: text, bytes, or a Binary-like object. */
export function labelText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (value && typeof value === 'object' && 'asText' in value && typeof value.asText === 'function') {
    return String(value.asText());
  }
  return null;
}

/** Normalize a raw `AccountNames` storage value. Unknown shapes give null (logged by the caller). */
export function parseAccountNames(raw: unknown): AccountNames | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const entry = (key: string) => {
    const e = record[key];
    return e && typeof e === 'object' ? labelText((e as Record<string, unknown>).label) : null;
  };
  const names = { lite: entry('lite'), full: entry('full') };
  return names.lite || names.full ? names : null;
}

/** The address an sr25519 account has in contracts: the last 20 bytes of keccak256(public key). */
export function contractAddress(publicKey: Uint8Array): Uint8Array {
  return keccak_256(publicKey).slice(12);
}

/** Call data for `nameOf(address)`: the 4-byte selector, then the address padded to 32 bytes. */
export function nameOfCallData(address: Uint8Array): Uint8Array {
  const data = new Uint8Array(4 + 32);
  data.set(keccak_256(new TextEncoder().encode('nameOf(address)')).slice(0, 4));
  data.set(address, data.length - address.length);
  return data;
}

/** Decode a contract's single `string` return value: offset, length, then the UTF-8 bytes. */
function decodeAbiString(data: Uint8Array): string {
  const wordAt = (at: number) => {
    if (at + 32 > data.length) throw new Error('Contract answer is too short');
    return Number(data.slice(at, at + 32).reduce((n, byte) => n * 256n + BigInt(byte), 0n));
  };
  const lengthAt = wordAt(0);
  const start = lengthAt + 32;
  const end = start + wordAt(lengthAt);
  if (end > data.length) throw new Error('Contract answer is cut short');
  return new TextDecoder('utf-8', { fatal: true }).decode(data.slice(start, end));
}

/** "mycoolname.dot" → "mycoolname". Usernames live in the same registry, so the short form is still unique. */
export function withoutEnding(fullName: string): string {
  return fullName.slice(0, fullName.lastIndexOf('.'));
}

const REVERTED = 1;

/** The name in a `ReviveApi.call` result for `nameOf`, or null if none is set. Throws if the call failed. */
export function parsePrimaryName(raw: unknown): string | null {
  const result = (raw as { result?: { success?: boolean; value?: { flags?: number; data?: unknown } } } | null)?.result;
  const value = result?.value;
  if (!result?.success || !(value?.data instanceof Uint8Array)) throw new Error('The contract call failed');
  if ((value.flags ?? 0) & REVERTED) throw new Error('The contract call reverted');
  const name = decodeAbiString(value.data);
  if (name === '') return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new Error('The contract returned an invalid name');
  return name;
}
