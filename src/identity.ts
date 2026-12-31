// Author identity lookup.
//
// Where the author's name comes from depends on the envelope version:
//   v1 → a placeholder table (prototype fixtures signed with the local test key)
//   v2 → dotNS on Asset Hub, through the Backend: the account's username (DotnsGateway.AccountNames),
//        else its primary name (DotnsReverseResolver.nameOf)
// Add a resolver to resolveAuthor for each new version.
import { displayName, withoutEnding, type AccountNames } from './dotns.ts';
import type { Outcome } from './host/problems.ts';

export interface AuthorIdentity {
  /** What the byline shows: a name, or the short key when the signer has no identity. */
  name: string;
  /**
   * 'placeholder' → a stand-in name for a known key (v1 prototype fixtures)
   * 'dotns'       → the account's dotNS username
   * 'primary'     → no username, but the account owns this dotNS name and set it as its primary name
   * 'key'         → no identity for this key; `name` is the shortened public key
   */
  source: 'placeholder' | 'dotns' | 'primary' | 'key';
  /** 'primary' only: the name with its ending ("mycoolname.dot"), for the signature card. */
  fullName?: string;
}

/** "0x36c636adb4…" → "0x36c636…a9ee45" */
export function shortKey(publicKeyHex: string): string {
  return `${publicKeyHex.slice(0, 8)}…${publicKeyHex.slice(-6)}`;
}

/** The identity shown while a name is unknown: the shortened public key. */
export function keyIdentity(publicKeyHex: string): AuthorIdentity {
  return { name: shortKey(publicKeyHex), source: 'key' };
}

/**
 * Placeholder names for specific keys. The local test key (tools/sign-fixtures.ts, derived
 * from a public string) signs the sample fixtures and shows as "test.01".
 */
export const PLACEHOLDER_BY_KEY: Readonly<Record<string, string>> = {
  '0x36c636adb46ef3b963ce7b610acf8edd57d90cf59c8d19ebbf897451b4a9ee45': 'test.01',
};

/** dotNS lookup used for v2 (Backend.namesOf). */
export type NamesLookup = (publicKeyHex: string) => Promise<Outcome<AccountNames | null>>;
/** Primary name lookup used for v2 when there is no username (Backend.primaryNameOf). */
export type PrimaryNameLookup = (publicKeyHex: string) => Promise<Outcome<string | null>>;

function resolveV1Author(publicKeyHex: string): AuthorIdentity {
  const known = PLACEHOLDER_BY_KEY[publicKeyHex.toLowerCase()];
  if (known) return { name: known, source: 'placeholder' };
  return keyIdentity(publicKeyHex);
}

async function resolveV2Author(
  publicKeyHex: string,
  lookup: NamesLookup | undefined,
  primaryLookup: PrimaryNameLookup | undefined,
): Promise<AuthorIdentity> {
  if (!lookup) throw new Error('v2 author lookup needs dotNS (no backend given)');
  const result = await lookup(publicKeyHex);
  if (!result.ok) throw new Error(`dotNS lookup failed: ${result.problem.detail}`);
  const name = displayName(result.value);
  if (name) return { name, source: 'dotns' };
  // Optional extra: if this lookup fails, the short key is still right.
  const primary = await primaryLookup?.(publicKeyHex);
  if (primary?.ok && primary.value) return { name: withoutEnding(primary.value), source: 'primary', fullName: primary.value };
  return keyIdentity(publicKeyHex);
}

/**
 * Resolve the signer's name using the source for this envelope version.
 * Throws if there is no source for the version or the username lookup fails; the reader then
 * keeps showing the short key (the signature is still verified).
 */
export async function resolveAuthor(
  version: number,
  publicKeyHex: string,
  lookup?: NamesLookup,
  primaryLookup?: PrimaryNameLookup,
): Promise<AuthorIdentity> {
  if (version === 1) return resolveV1Author(publicKeyHex);
  if (version === 2) return resolveV2Author(publicKeyHex, lookup, primaryLookup);
  throw new Error(`no author name source for envelope version ${version}`);
}
