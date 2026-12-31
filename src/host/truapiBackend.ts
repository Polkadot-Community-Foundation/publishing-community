// The Backend inside dot.li. Thin: each method is one TruAPI call (or one chain read) plus a
// translation into an Outcome, and every call is written to the diagnostics log.
import {
  asProductId,
  getHostChainInfo,
  getHostProvider,
  getPreimageManager,
  getTruApi,
  isInsideContainer,
  navigateTo,
  type TruApi,
} from '@parity/product-sdk-host';
import type { ResultAsync } from 'neverthrow';
import { AccountId, Binary, createClient } from 'polkadot-api';
import { CONFIG } from '../config.ts';
import { trace } from '../debugLog.ts';
import { contractAddress, nameOfCallData, parseAccountNames, parsePrimaryName } from '../dotns.ts';
import { entryRetention, type EntryRetention } from '../retention.ts';
import { bytesToHex, hexToBytes } from '../envelope.ts';
import type { Backend } from './backend.ts';
import { describe, fail, isAllowanceProblem, ok, problemFrom, type Outcome } from './problems.ts';

/** One logged TruAPI call: → name, then ✓ value or ✗ problem. Never throws. */
async function call<T, U>(name: string, run: () => ResultAsync<T, unknown>, map: (v: T) => U): Promise<Outcome<U>> {
  trace('host', `→ ${name}`);
  try {
    const r = await run();
    if (r.isErr()) {
      const problem = problemFrom(r.error);
      trace('host', `✗ ${name}`, problem);
      return { ok: false, problem };
    }
    const value = map(r.value);
    trace('host', `✓ ${name}`, value);
    return ok(value);
  } catch (e) {
    trace('host', `✗ ${name} (threw)`, describe(e));
    return fail('failed', describe(e));
  }
}

/** Account values from the chain client: SS58 text or raw bytes → 0x hex public key. */
export function accountToHex(raw: unknown): string | null {
  if (typeof raw === 'string') {
    if (/^0x[0-9a-fA-F]{64}$/.test(raw)) return raw.toLowerCase();
    try {
      return bytesToHex(AccountId().enc(raw));
    } catch {
      return null;
    }
  }
  if (raw instanceof Uint8Array && raw.length === 32) return bytesToHex(raw);
  return null;
}

type UnsafeApi = ReturnType<ReturnType<typeof createClient>['getUnsafeApi']>;
type ChainName = 'AssetHub' | 'People' | 'Bulletin';

const GENESIS_FALLBACK: Record<ChainName, { value: () => string; env: string }> = {
  AssetHub: { value: () => CONFIG.assetHubGenesis, env: 'VITE_ASSET_HUB_GENESIS' },
  People: { value: () => CONFIG.peopleGenesis, env: 'VITE_PEOPLE_GENESIS' },
  Bulletin: { value: () => CONFIG.bulletinGenesis, env: 'VITE_BULLETIN_GENESIS' },
};

/** A chain through dot.li's own connection (genesis from host discovery, else the build config). */
async function connectChain(name: ChainName): Promise<UnsafeApi> {
  const info = await getHostChainInfo([name]);
  trace('chain', `host chain discovery (${name})`, info);
  const fallback = GENESIS_FALLBACK[name];
  const genesis = info?.chains[name] ?? fallback.value();
  if (!genesis) throw new Error(`dot.li didn’t say which ${name} chain to use, and ${fallback.env} is empty`);
  const provider = await getHostProvider(genesis as `0x${string}`);
  if (!provider) throw new Error(`dot.li has no provider for the ${name} chain`);
  trace('chain', `connected to ${name}`, genesis);
  return createClient(provider).getUnsafeApi();
}

/** One shared connection per chain, retried on the next use if connecting failed. */
function lazyChain(name: ChainName): () => Promise<UnsafeApi> {
  let api: Promise<UnsafeApi> | null = null;
  return () => {
    api ??= connectChain(name).catch((e) => {
      api = null;
      throw e;
    });
    return api;
  };
}

/** Returns the dot.li backend, or null when this page isn't running inside dot.li. */
export async function connectHost(): Promise<Backend | null> {
  const inside = await isInsideContainer();
  trace('host', `isInsideContainer → ${inside}`);
  if (!inside) return null;
  const truApi = await getTruApi();
  trace('host', `getTruApi → ${truApi ? 'client' : 'null'}`);
  if (!truApi) return null;
  return createTruapiBackend(truApi);
}

export function createTruapiBackend(truApi: TruApi): Backend {
  const productAccountId = {
    dotNsIdentifier: asProductId(CONFIG.productId),
    derivationIndex: { tag: 'Index' as const, value: 0 },
  };
  trace('host', 'dot.li backend ready', { network: CONFIG.network, productId: CONFIG.productId });

  const assetHub = lazyChain('AssetHub'); // dotNS: account → names, for bylines
  const people = lazyChain('People'); // usernames: name → account, for signing as the identity
  const bulletin = lazyChain('Bulletin'); // how long uploads are kept (read-only)

  let allowanceRequested = false;

  return {
    kind: 'host',

    productPublicKey: () =>
      call('account.getAccount', () => truApi.account.getAccount({ productAccountId }), (r) => r.account.publicKey.toLowerCase()),

    username: () => call('account.getUserId', () => truApi.account.getUserId(), (r) => r.primaryUsername),

    login: () =>
      call('account.requestLogin', () => truApi.account.requestLogin({ reason: 'Sign in to publish with your name' }), (r) => r),

    // Any username, full ("alice") or lite ("alice.01"): the People chain records its owner.
    async ownerOf(username) {
      trace('people', `→ Resources.UsernameOwnerOf(${username})`);
      try {
        const api = await people();
        const raw: unknown = await api.query.Resources.UsernameOwnerOf.getValue(Binary.fromText(username));
        trace('people', `✓ UsernameOwnerOf raw`, raw);
        if (raw === undefined || raw === null) return fail('notFound', `No owner recorded for “${username}”.`);
        const hex = accountToHex(raw);
        return hex ? ok(hex) : fail('failed', `Unexpected owner value: ${describe(raw)}`);
      } catch (e) {
        trace('people', '✗ UsernameOwnerOf', describe(e));
        return fail('failed', describe(e));
      }
    },

    async namesOf(publicKeyHex) {
      trace('dotns', `→ DotnsGateway.AccountNames(${publicKeyHex})`);
      try {
        const api = await assetHub();
        const ss58 = AccountId().dec(hexToBytes(publicKeyHex, 32, 'publicKey'));
        const raw: unknown = await api.query.DotnsGateway.AccountNames.getValue(ss58);
        trace('dotns', `✓ AccountNames raw`, raw);
        return ok(parseAccountNames(raw));
      } catch (e) {
        trace('dotns', '✗ AccountNames', describe(e));
        return fail('failed', describe(e));
      }
    },

    // A read-only contract call: nothing is signed or paid, so any account can be the caller.
    async primaryNameOf(publicKeyHex) {
      if (!CONFIG.reverseResolver) return ok(null);
      trace('dotns', `→ DotnsReverseResolver.nameOf(${publicKeyHex})`);
      try {
        const api = await assetHub();
        const caller = AccountId().dec(new Uint8Array(32));
        const data = nameOfCallData(contractAddress(hexToBytes(publicKeyHex, 32, 'publicKey')));
        const raw: unknown = await api.apis.ReviveApi.call(caller, CONFIG.reverseResolver, 0n, undefined, undefined, data);
        const name = parsePrimaryName(raw);
        trace('dotns', '✓ nameOf', name);
        return ok(name);
      } catch (e) {
        trace('dotns', '✗ nameOf', describe(e));
        return fail('failed', describe(e));
      }
    },

    sign(account, publicKeyHex, payload) {
      const bytes = { tag: 'Bytes' as const, value: { bytes: bytesToHex(payload) as `0x${string}` } };
      return account === 'product'
        ? call('signing.signRaw', () => truApi.signing.signRaw({ account: productAccountId, payload: bytes }), (r) => r.signature)
        : call(
            'signing.signRawWithLegacyAccount',
            () => truApi.signing.signRawWithLegacyAccount({ signer: publicKeyHex, payload: bytes }),
            (r) => r.signature,
          );
    },

    // Submit straight away: dot.li sets up or tops up the Bulletin allowance on its own when it
    // can. Only if the submit fails for lack of one, ask for it (that always shows a popup), once
    // per visit, and submit again.
    async upload(bytes) {
      const hex = bytesToHex(bytes) as `0x${string}`;
      const submit = () => call('preimage.submit', () => truApi.preimage.submit(hex), (key) => key.toLowerCase());
      const first = await submit();
      if (first.ok || allowanceRequested || !isAllowanceProblem(first.problem)) return first;
      allowanceRequested = true;
      const allocated = await call(
        'resourceAllocation.request(BulletinAllowance)',
        () => truApi.resourceAllocation.request({ resources: [{ tag: 'BulletinAllowance' }] }),
        (r) => r.outcomes,
      );
      if (!allocated.ok) return allocated;
      if (allocated.value[0] !== 'Allocated') return fail('rejected', `Storage allowance: ${allocated.value[0]}`);
      return submit();
    },

    async retention(hashesHex) {
      trace('bulletin', `→ retention of ${hashesHex.length} upload(s)`);
      let api: UnsafeApi;
      try {
        api = await bulletin();
      } catch (e) {
        // dot.li's RPC-gateway mode doesn't offer Bulletin to apps; its light-client modes do.
        const unsupported = e instanceof Error && e.name === 'ChainNotSupportedError';
        trace('bulletin', '✗ no Bulletin chain from the host', describe(e));
        return fail(unsupported ? 'unsupported' : 'failed', describe(e));
      }
      try {
        const [retention, nowBlock, nowMs] = await Promise.all([
          api.query.TransactionStorage.RetentionPeriod.getValue() as Promise<number>,
          api.query.System.Number.getValue() as Promise<number>,
          api.query.Timestamp.Now.getValue() as Promise<bigint>,
        ]);
        const out: EntryRetention[] = await Promise.all(
          hashesHex.map(async (hash) => {
            const [position, renewal] = await Promise.all([
              api.query.TransactionStorage.TransactionByContentHash.getValue(hash) as Promise<[number, number] | undefined>,
              api.query.DataRenewal.Renewals.getValue(hash) as Promise<{ paid: boolean } | undefined>,
            ]);
            return entryRetention(hash, { position: position ?? null, paid: !!renewal?.paid, retention, nowBlock, nowMs: Number(nowMs) });
          }),
        );
        trace('bulletin', '✓ retention', out.map((e) => ({ hash: e.hash.slice(0, 10), live: e.live, keptUntil: e.keptUntil?.toISOString() })));
        return ok(out);
      } catch (e) {
        trace('bulletin', '✗ retention', describe(e));
        return fail('failed', describe(e));
      }
    },

    async openApp(url) {
      trace('host', `→ navigateTo ${url}`);
      const r = await navigateTo(url);
      if (!r.ok) trace('host', '✗ navigateTo', describe(r.error));
    },

    async fetch(hashHex, timeoutMs) {
      trace('host', `→ preimage.lookup(${hashHex})`, { timeoutMs });
      const manager = await getPreimageManager();
      if (!manager) return fail('unavailable', 'No preimage manager');
      return new Promise((resolve) => {
        let done = false;
        let sub: { unsubscribe(): void } | null = null;
        const finish = (o: Outcome<Uint8Array>) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          sub?.unsubscribe();
          trace('host', o.ok ? `✓ preimage.lookup (${o.value.length} bytes)` : `✗ preimage.lookup`, o.ok ? undefined : o.problem);
          resolve(o);
        };
        const timer = setTimeout(() => finish(fail('notFound', `Not found within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
        const subscription = manager.lookup(hashHex as `0x${string}`, (value) => {
          if (value) finish(ok(value));
          else trace('host', 'preimage.lookup: not found yet, waiting');
        });
        subscription.onInterrupt((reason) => finish(fail('failed', `Lookup interrupted: ${describe(reason)}`)));
        if (done) subscription.unsubscribe(); // answered synchronously
        else sub = subscription;
      });
    },
  };
}
