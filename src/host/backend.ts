// Everything the publish page and the reader need from the outside world, in one interface.
// Two implementations:
//   truapiBackend.ts  inside dot.li (TruAPI host calls, dotNS reads on Asset Hub)
//   localBackend.ts   outside dot.li, for development (local test keys, browser storage)
// Every method returns an Outcome instead of throwing, so its result maps straight onto
// a state-machine event.
import type { AccountNames } from '../dotns.ts';
import type { EntryRetention } from '../retention.ts';
import type { Outcome } from './problems.ts';

export type Account = 'identity' | 'product';
export type LoginResult = 'Success' | 'AlreadyConnected' | 'Rejected';

export interface Backend {
  readonly kind: 'host' | 'local';
  /** The app's product account public key (0x hex). */
  productPublicKey(): Promise<Outcome<string>>;
  /** The signed-in user's username, e.g. "gavofyork.01". */
  username(): Promise<Outcome<string>>;
  /** Ask dot.li to sign the user in. */
  login(): Promise<Outcome<LoginResult>>;
  /** dotNS: which account (0x hex public key) owns this username. */
  ownerOf(username: string): Promise<Outcome<string>>;
  /** dotNS: the usernames of an account, or null if it has none. */
  namesOf(publicKeyHex: string): Promise<Outcome<AccountNames | null>>;
  /** dotNS: the name an account owns and set as its primary name ("mycoolname.dot"), or null. */
  primaryNameOf(publicKeyHex: string): Promise<Outcome<string | null>>;
  /** Sign exact bytes (already `<Bytes>`-wrapped) with one of the two accounts. Returns the signature, 0x hex. */
  sign(account: Account, publicKeyHex: string, payload: Uint8Array): Promise<Outcome<string>>;
  /** Store bytes on Bulletin. Returns the blake2b-256 key, 0x hex. */
  upload(bytes: Uint8Array): Promise<Outcome<string>>;
  /** Fetch bytes stored under a blake2b-256 key, waiting up to timeoutMs. */
  fetch(hashHex: string, timeoutMs: number): Promise<Outcome<Uint8Array>>;
  /**
   * How long each upload is kept on Bulletin (read-only chain storage, no signing). Fails with
   * 'unsupported' when the host doesn't offer apps the Bulletin chain (dot.li's RPC-gateway mode).
   */
  retention(hashesHex: string[]): Promise<Outcome<EntryRetention[]>>;
  /** Open another app or a web page: inside dot.li another .paseo/.dot app, outside a new tab. */
  openApp(url: string): Promise<void>;
}

let chosen: Promise<Backend> | null = null;

/** dot.li if we're inside it, otherwise the local development backend. Decided once per page. */
export function getBackend(): Promise<Backend> {
  chosen ??= (async () => {
    const { connectHost } = await import('./truapiBackend.ts');
    const host = await connectHost();
    if (host) return host;
    const { createLocalBackend } = await import('./localBackend.ts');
    return createLocalBackend();
  })();
  return chosen;
}
