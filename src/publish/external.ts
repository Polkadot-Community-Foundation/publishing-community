// Publishing with another key: the author signs somewhere else (polkadot.js, or Polkadot Vault
// through the polkadot.js extension) and pastes the signature here. No DOM, no network.
import { getSs58AddressInfo } from 'polkadot-api';
import type { Outcome } from '../host/problems.ts';
import { resolveAuthor, type AuthorIdentity, type NamesLookup, type PrimaryNameLookup } from '../identity.ts';
import { buildSignedArticle, normalizeSignature } from './flow.ts';
import { bytesToHex } from '../envelope.ts';

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const no = (message: string): { ok: false; message: string } => ({ ok: false, message });

export interface ExternalAccount {
  /** The address as the author wrote it, so it matches what their wallet shows. */
  address: string;
  publicKey: string;
}

/** Read an account address. Messages never repeat the text: it could be a pasted secret. */
export function parseAccount(text: string): Checked<ExternalAccount> {
  const address = text.trim();
  if (!address) return no('Paste the address of the account you’ll sign with.');
  if (/^0x[0-9a-f]{40}$/i.test(address)) return no('That’s an Ethereum-style address. Use the account’s Polkadot address.');
  const info = getSs58AddressInfo(address);
  if (!info.isValid || info.publicKey.length !== 32) return no('That isn’t a Polkadot address. Copy it again from your wallet.');
  return { ok: true, value: { address, publicKey: bytesToHex(info.publicKey) } };
}

/** Check a pasted signature before the publish flow sees it, so a wrong paste can be corrected. */
export function checkSignature(publicKey: string, markdown: string, text: string): Checked<string> {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return no('Paste the signature first.');
  const signature = normalizeSignature(/^0x/i.test(compact) ? compact : `0x${compact}`);
  if (!signature.ok) return no('That isn’t a complete sr25519 signature. It starts with 0x, followed by 128 or 130 characters.');
  if (!buildSignedArticle(publicKey, markdown, signature.value).ok) {
    return no('This signature doesn’t match. Check that you signed with the account above (it must be an sr25519 account) and pasted the whole message.');
  }
  return signature;
}

/** Who readers will see. `failed`: a name lookup didn't answer, so there may be a name we can't show. */
export type AuthorPreview = { s: 'loading' } | { s: 'ready'; author: AuthorIdentity } | { s: 'failed' };

export async function previewAuthor(publicKey: string, names: NamesLookup, primaryName: PrimaryNameLookup): Promise<AuthorPreview> {
  let primaryFailed = false;
  const primary: PrimaryNameLookup = async (pk): Promise<Outcome<string | null>> => {
    const result = await primaryName(pk);
    primaryFailed = !result.ok;
    return result;
  };
  try {
    const author = await resolveAuthor(2, publicKey, names, primary);
    return primaryFailed ? { s: 'failed' } : { s: 'ready', author };
  } catch {
    return { s: 'failed' };
  }
}

// ---------- surviving a reload while the author is away signing ----------

/** An article waiting for its signature. Its images are already uploaded. */
export interface WaitingArticle extends ExternalAccount {
  fileName: string;
  /** Exactly the text to sign, with ipfs:// image links. */
  markdown: string;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const WAITING_KEY = 'publish-waiting-for-signature';

/** Returns false if the browser wouldn't keep it (blocked or full storage). */
export function saveWaiting(store: () => Store, waiting: WaitingArticle): boolean {
  try {
    store().setItem(WAITING_KEY, JSON.stringify(waiting));
    return true;
  } catch {
    return false;
  }
}

export function loadWaiting(store: () => Store): WaitingArticle | null {
  try {
    const data = JSON.parse(store().getItem(WAITING_KEY) ?? 'null') as Partial<WaitingArticle> | null;
    if (typeof data?.address !== 'string' || typeof data.fileName !== 'string' || typeof data.markdown !== 'string') return null;
    const account = parseAccount(data.address);
    return account.ok ? { ...account.value, fileName: data.fileName, markdown: data.markdown } : null;
  } catch {
    return null;
  }
}

export function clearWaiting(store: () => Store): void {
  try {
    store().removeItem(WAITING_KEY);
  } catch {
    /* nothing was kept */
  }
}
