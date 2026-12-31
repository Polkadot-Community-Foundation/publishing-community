// Publishing with another key: address and signature checks, and what survives a reload.
import { cryptoWaitReady, encodeAddress, sr25519PairFromSeed, sr25519Sign } from '@polkadot/util-crypto';
import { u8aToHex, u8aWrapBytes } from '@polkadot/util';
import { beforeAll, describe, expect, it } from 'vitest';
import { bytesToHex } from '../src/envelope.ts';
import { ok, fail } from '../src/host/problems.ts';
import { checkSignature, clearWaiting, loadWaiting, parseAccount, previewAuthor, saveWaiting } from '../src/publish/external.ts';
import { initialPublish, isBusy, publishNext, signingPayload } from '../src/publish/flow.ts';

const md = '# Title\n\ncafé 日本語 ![a](ipfs://x)\n';
let pair: ReturnType<typeof sr25519PairFromSeed>;
let pk: string;
beforeAll(async () => {
  await cryptoWaitReady();
  pair = sr25519PairFromSeed(new Uint8Array(32).fill(7));
  pk = bytesToHex(pair.publicKey);
});

/** What polkadot.js Apps and its extension do with a pasted hex message: each wraps it if needed. */
const polkadotJsSign = (messageHex: string) => u8aToHex(sr25519Sign(u8aWrapBytes(u8aToHex(u8aWrapBytes(messageHex))), pair));

describe('account address', () => {
  it('reads an address of any network, with spaces around it', () => {
    for (const prefix of [0, 2, 42]) {
      const address = encodeAddress(pair.publicKey, prefix);
      expect(parseAccount(`  ${address}\n`)).toEqual({ ok: true, value: { address, publicKey: pk } });
    }
  });
  it('rejects anything else, without repeating it (it could be a secret)', () => {
    const secret = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk';
    for (const text of ['', secret, pk, `0x${'ab'.repeat(20)}`, encodeAddress(pair.publicKey, 0).slice(0, -1)]) {
      const r = parseAccount(text);
      expect(r.ok).toBe(false);
      if (!r.ok && text) expect(r.message).not.toContain(text);
    }
  });
});

describe('pasted signature', () => {
  it('accepts what polkadot.js returns, with or without the MultiSignature prefix', () => {
    const sig = polkadotJsSign(bytesToHex(signingPayload(pk, md)));
    const prefixed = `0x01${sig.slice(2)}`;
    for (const text of [sig, prefixed, ` ${sig}\n`, sig.slice(2)]) expect(checkSignature(pk, md, text)).toEqual({ ok: true, value: sig });
  });
  it('explains a signature that is incomplete, for another text, or by another account', () => {
    const sig = polkadotJsSign(bytesToHex(signingPayload(pk, md)));
    const message = (r: ReturnType<typeof checkSignature>) => (r.ok ? '' : r.message);
    expect(message(checkSignature(pk, md, ''))).toMatch(/Paste/);
    expect(message(checkSignature(pk, md, sig.slice(0, -4)))).toMatch(/complete/);
    expect(message(checkSignature(pk, `${md} `, sig))).toMatch(/doesn’t match/);
    const other = bytesToHex(sr25519PairFromSeed(new Uint8Array(32).fill(8)).publicKey);
    expect(message(checkSignature(other, md, sig))).toMatch(/doesn’t match/);
  });
});

describe('author preview', () => {
  const none = async () => ok(null);
  it('shows the purchased name, the key, or that a lookup failed', async () => {
    expect(await previewAuthor(pk, none, async () => ok('mycoolname.dot'))).toMatchObject({ s: 'ready', author: { name: 'mycoolname', source: 'primary' } });
    expect(await previewAuthor(pk, none, none)).toMatchObject({ s: 'ready', author: { source: 'key' } });
    expect(await previewAuthor(pk, none, async () => fail('failed', 'down'))).toEqual({ s: 'failed' });
    expect(await previewAuthor(pk, async () => fail('failed', 'down'), none)).toEqual({ s: 'failed' });
  });
});

describe('waiting for the signature', () => {
  const memory = () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    return { data, get: () => store };
  };
  it('survives a reload with exactly the same text, until cleared', () => {
    const { get } = memory();
    const waiting = { address: encodeAddress(pair.publicKey, 0), publicKey: pk, fileName: 'a.md', markdown: '\ufeff# T\r\n' };
    expect(saveWaiting(get, waiting)).toBe(true);
    expect(loadWaiting(get)).toEqual(waiting);
    clearWaiting(get);
    expect(loadWaiting(get)).toBe(null);
  });
  it('copes with damaged data and with storage the browser blocks', () => {
    const { data, get } = memory();
    const waiting = { address: encodeAddress(pair.publicKey, 0), publicKey: pk, fileName: 'a.md', markdown: md };
    saveWaiting(get, waiting);
    for (const key of data.keys()) data.set(key, '{"address":');
    expect(loadWaiting(get)).toBe(null);
    const blocked = () => {
      throw new Error('SecurityError');
    };
    expect(saveWaiting(blocked, waiting)).toBe(false);
    expect(loadWaiting(blocked)).toBe(null);
    expect(() => clearWaiting(blocked)).not.toThrow();
  });
  it('blocks a new article while waiting, and cancelling goes back to idle', () => {
    const s = publishNext(initialPublish, { type: 'start', account: 'external', images: 0 });
    expect(s).toEqual({ s: 'signing', account: 'external' });
    expect(isBusy(s)).toBe(true);
    expect(publishNext(s, { type: 'signFailed', problem: { kind: 'rejected', detail: '' } }).s).toBe('idle');
  });
});
