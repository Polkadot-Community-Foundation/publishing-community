// Envelope v2, article ids, the two publish state machines, and the small pure helpers around
// the dot.li backend. Everything here runs without dot.li.
import { u8aWrapBytes } from '@polkadot/util';
import { cryptoWaitReady, sr25519Verify } from '@polkadot/util-crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import { getPublicKey, secretFromSeed, sign } from '@scure/sr25519';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { cidFromHash, hashFromCid, looksLikeCid } from '../src/cid.ts';
import { parseConfig, shareUrl } from '../src/config.ts';
import { contractAddress, displayName, isLiteUsername, nameOfCallData, parseAccountNames, parsePrimaryName } from '../src/dotns.ts';
import {
  bytesToHex,
  hexToBytes,
  isWrapped,
  markdownHash,
  openEnvelope,
  ReaderError,
  V2_DOMAIN,
  v2SigningPayload,
  wrapBytes,
} from '../src/envelope.ts';
import { isAllowanceProblem, problemFrom } from '../src/host/problems.ts';
import { resolveAuthor } from '../src/identity.ts';
import { buildSignedArticle, diagnoseSignature, initialPublish, normalizeSignature, publishNext, signingPayload, type PublishState } from '../src/publish/flow.ts';
import { initialSession, menuEntry, sessionNext, type Session } from '../src/publish/session.ts';

const secret = secretFromSeed(new Uint8Array(32).fill(3));
const pk = getPublicKey(secret);
const pkHex = bytesToHex(pk);
const md = '﻿# Title\r\n\r\ncafé 日本語 🛰️\n';
const enc = (s: string) => new TextEncoder().encode(s);
const signV2 = (markdown = md) => bytesToHex(sign(secret, v2SigningPayload(pk, markdown)));

describe('envelope v2', () => {
  it('payload is <Bytes> || domain || key || blake2b-256(markdown) || </Bytes>', () => {
    const p = v2SigningPayload(pk, md);
    const domain = enc(V2_DOMAIN);
    expect(domain.length).toBe(31);
    expect(p.length).toBe(7 + 31 + 32 + 32 + 8);
    expect(new TextDecoder().decode(p.slice(0, 7))).toBe('<Bytes>');
    expect(new TextDecoder().decode(p.slice(-8))).toBe('</Bytes>');
    expect(Array.from(p.slice(7, 38))).toEqual(Array.from(domain));
    expect(Array.from(p.slice(38, 70))).toEqual(Array.from(pk));
    expect(Array.from(p.slice(70, 102))).toEqual(Array.from(blake2b(enc(md), { dkLen: 32 })));
    expect(Array.from(p.slice(70, 102))).toEqual(Array.from(markdownHash(md)));
  });

  it('wraps exactly like @polkadot/util u8aWrapBytes (what wallets do), and never twice', () => {
    const inner = enc('hello');
    expect(Array.from(wrapBytes(inner))).toEqual(Array.from(u8aWrapBytes(inner)));
    const once = wrapBytes(inner);
    expect(isWrapped(once)).toBe(true);
    expect(wrapBytes(once)).toBe(once);
    expect(isWrapped(inner)).toBe(false);
  });

  it('a v2 envelope verifies, also with @polkadot/util-crypto, and any change breaks it', async () => {
    await cryptoWaitReady();
    const signature = signV2();
    const json = JSON.stringify({ version: 2, algorithm: 'sr25519', publicKey: pkHex, markdown: md, signature });
    expect(openEnvelope(json).markdown).toBe(md);
    expect(sr25519Verify(v2SigningPayload(pk, md), signature, pk)).toBe(true);
    const tampered = JSON.stringify({ version: 2, algorithm: 'sr25519', publicKey: pkHex, markdown: md.replace('café', 'cafe'), signature });
    expect(() => openEnvelope(tampered)).toThrow(ReaderError);
    // A v2 signature is not a valid v1 signature for the same text (and vice versa).
    const asV1 = JSON.stringify({ version: 1, algorithm: 'sr25519', publicKey: pkHex, markdown: md, signature });
    expect(() => openEnvelope(asV1)).toThrow(ReaderError);
  });
});

describe('article ids (CID)', () => {
  const hash = bytesToHex(new Uint8Array(32).map((_, i) => i));
  it('matches multiformats: CIDv1, raw, blake2b-256, base32', () => {
    // Reference computed with multiformats' CID.createV1(0x55, digest(0xb220, 0x00…1f)).
    expect(cidFromHash(hash)).toBe('bafk2bzaceaaacaqdaqcqmbyibefawdanbyhraeiscmkbkfqxdamrugy4dupb6');
  });
  it('round-trips and rejects other ids', () => {
    expect(hashFromCid(cidFromHash(hash))).toBe(hash);
    expect(looksLikeCid('polkadot-roundup-2025')).toBe(false);
    expect(looksLikeCid('bafkreigh2akiscaildc')).toBe(false); // sha2 raw CID, truncated
    expect(hashFromCid('b' + 'a'.repeat(58))).toBe(null);
  });
});

describe('publish flow', () => {
  const signed = (): PublishState => {
    const s1 = publishNext(initialPublish, { type: 'start', account: 'product', images: 0 });
    return publishNext(s1, { type: 'signature', publicKey: pkHex, markdown: md, signature: signV2() });
  };

  it('start → signing → uploading → published with a CID', () => {
    const s2 = signed();
    expect(s2.s).toBe('uploading');
    const hash = bytesToHex(new Uint8Array(32).fill(1));
    const s3 = publishNext(s2, { type: 'uploaded', hash, at: '2026-12-09T12:00:00Z' });
    expect(s3.s).toBe('published');
    if (s3.s === 'published') expect(hashFromCid(s3.cid)).toBe(hash);
  });

  it('cancel in dot.li returns to idle with a notice; other errors fail', () => {
    const s1 = publishNext(initialPublish, { type: 'start', account: 'identity', images: 0 });
    const cancelled = publishNext(s1, { type: 'signFailed', problem: { kind: 'rejected', detail: '' } });
    expect(cancelled).toEqual({ s: 'idle', notice: expect.stringMatching(/cancelled/) });
    expect(publishNext(s1, { type: 'signFailed', problem: { kind: 'permissionDenied', detail: '' } }).s).toBe('failed');
  });

  it('a bad signature never reaches upload, and the diagnosis says what it verifies against', () => {
    const s1 = publishNext(initialPublish, { type: 'start', account: 'product', images: 0 });
    const inner = v2SigningPayload(pk, md).slice(7, -8); // as if the host signed without the wrapper
    const wrong = bytesToHex(sign(secret, inner));
    const s2 = publishNext(s1, { type: 'signature', publicKey: pkHex, markdown: md, signature: wrong });
    expect(s2.s).toBe('failed');
    if (s2.s === 'failed') expect(s2.detail).toMatch(/verifies against: inner/);
    expect(diagnoseSignature(pkHex, md, signV2())).toBe('expected');
  });

  it('upload failure keeps the signed envelope; retry reuses it', () => {
    const s2 = signed();
    const failed = publishNext(s2, { type: 'uploadFailed', problem: { kind: 'failed', detail: 'x' } });
    expect(failed.s).toBe('uploadFailed');
    const again = publishNext(failed, { type: 'retry' });
    expect(again.s).toBe('uploading');
    if (again.s === 'uploading' && s2.s === 'uploading') {
      expect(again.signed.json).toBe(s2.signed.json);
      expect(again.attempt).toBe(2);
    }
  });

  it('ignores events that don’t fit the current state', () => {
    expect(publishNext(initialPublish, { type: 'uploaded', hash: '0x', at: '' })).toBe(initialPublish);
    const s1 = publishNext(initialPublish, { type: 'start', account: 'product', images: 0 });
    expect(publishNext(s1, { type: 'start', account: 'identity', images: 0 })).toBe(s1);
    expect(publishNext(s1, { type: 'reset' })).toBe(s1); // can't reset mid-signing
  });

  it('normalizes 65-byte MultiSignatures and rejects other shapes', () => {
    const sig = signV2();
    expect(normalizeSignature(sig)).toEqual({ ok: true, value: sig });
    expect(normalizeSignature('0x01' + sig.slice(2))).toEqual({ ok: true, value: sig });
    expect(normalizeSignature('0x1234').ok).toBe(false);
    expect(buildSignedArticle(pkHex, md, '0x01' + sig.slice(2)).ok).toBe(true);
  });

  it('signingPayload is the v2 payload for a hex key', () => {
    expect(Array.from(signingPayload(pkHex, md))).toEqual(Array.from(v2SigningPayload(pk, md)));
  });
});

describe('session', () => {
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const no = (kind: 'notConnected' | 'permissionDenied' | 'rejected' | 'failed' | 'unsupported') => ({ ok: false as const, problem: { kind, detail: '' } });
  const run = (...events: Parameters<typeof sessionNext>[1][]): Session => events.reduce(sessionNext, initialSession);

  it('identity waits until the menu asks for it', () => {
    expect(initialSession.identity.s).toBe('idle');
    expect(menuEntry('identity', initialSession).action).toBe(null);
    expect(run({ type: 'identityRequested' }).identity.s).toBe('loading');
    const loading = run({ type: 'identityRequested' });
    expect(sessionNext(loading, { type: 'identityRequested' })).toBe(loading);
  });

  it('a full username (no .NN) resolves and publishes like a lite one', () => {
    let s = run({ type: 'identityRequested' }, { type: 'username', result: ok('alice') });
    expect(s.identity).toEqual({ s: 'resolving', username: 'alice' });
    s = sessionNext(s, { type: 'owner', username: 'alice', result: ok(pkHex) });
    expect(menuEntry('identity', s)).toMatchObject({ action: 'publish', name: 'alice', publicKey: pkHex });
  });

  it('username → resolving → ready, and the menu offers publishing under that name', () => {
    const s = run({ type: 'backend', kind: 'host' }, { type: 'username', result: ok('alice.01') }, { type: 'owner', username: 'alice.01', result: ok(pkHex) });
    expect(s.identity).toEqual({ s: 'ready', publicKey: pkHex, username: 'alice.01' });
    expect(menuEntry('identity', s)).toMatchObject({ action: 'publish', name: 'alice.01', publicKey: pkHex });
  });

  it('not connected → needsLogin → loggingIn → loading again; a rejected login goes back', () => {
    let s = run({ type: 'username', result: no('notConnected') });
    expect(s.identity.s).toBe('needsLogin');
    expect(menuEntry('identity', s).action).toBe('login');
    s = sessionNext(s, { type: 'loginStarted' });
    expect(s.identity.s).toBe('loggingIn');
    expect(sessionNext(s, { type: 'login', result: ok('Rejected' as const) }).identity.s).toBe('needsLogin');
    expect(sessionNext(s, { type: 'login', result: ok('Success' as const) }).identity.s).toBe('loading');
  });

  it('denied identity disables only the identity row; the product account still works', () => {
    const s = run({ type: 'username', result: no('permissionDenied') }, { type: 'product', result: ok(pkHex) });
    expect(s.identity.s).toBe('denied');
    expect(menuEntry('identity', s).action).toBe(null);
    expect(menuEntry('product', s)).toMatchObject({ action: 'publish', keyOnly: true, publicKey: pkHex });
  });

  it('a late owner answer for another username is ignored; lookup failures keep the username', () => {
    const s = run({ type: 'username', result: ok('alice.01') });
    expect(sessionNext(s, { type: 'owner', username: 'bob.02', result: ok(pkHex) })).toBe(s);
    const failed = sessionNext(s, { type: 'owner', username: 'alice.01', result: no('unsupported') });
    expect(failed.identity).toMatchObject({ s: 'failed', username: 'alice.01' });
    expect(menuEntry('identity', failed).action).toBe(null);
  });
});

describe('host error mapping', () => {
  it('reads TruAPI call errors', () => {
    expect(problemFrom({ tag: 'Domain', value: { tag: 'V1', value: { tag: 'Rejected' } } }).kind).toBe('rejected');
    expect(problemFrom({ tag: 'Domain', value: { tag: 'V1', value: { tag: 'NotConnected' } } }).kind).toBe('notConnected');
    expect(problemFrom({ tag: 'Domain', value: { tag: 'V1', value: { tag: 'PermissionDenied' } } }).kind).toBe('permissionDenied');
    expect(problemFrom({ tag: 'Denied' }).kind).toBe('permissionDenied');
    expect(problemFrom({ tag: 'Unsupported' }).kind).toBe('unsupported');
    expect(problemFrom({ tag: 'HostFailure', value: { reason: 'boom' } })).toEqual({ kind: 'failed', detail: expect.stringMatching(/boom/) });
    expect(problemFrom(new Error('timeout')).detail).toMatch(/timeout/);
  });
});

describe('storage allowance', () => {
  it('asks for the allowance only when the submit failed for lack of one', () => {
    const p = (kind: 'failed' | 'rejected' | 'permissionDenied', detail: string) => ({ kind, detail });
    expect(isAllowanceProblem(p('failed', '{"reason":"Bulletin allowance allocation was rejected by the signing host"}'))).toBe(true);
    expect(isAllowanceProblem(p('failed', 'allowance rejected: dry-run'))).toBe(true);
    expect(isAllowanceProblem(p('failed', '{"reason":"Permission denied"}'))).toBe(false);
    expect(isAllowanceProblem(p('rejected', 'allowance'))).toBe(false);
    expect(isAllowanceProblem(p('failed', 'timeout: watch, inclusion unverified'))).toBe(false);
  });
});

describe('dotNS helpers and v2 names', () => {
  it('lite vs full usernames, display preference and record parsing', () => {
    expect(isLiteUsername('alice.01')).toBe(true);
    expect(isLiteUsername('alice')).toBe(false);
    expect(displayName({ lite: 'alice.01', full: 'alice' })).toBe('alice');
    expect(displayName({ lite: 'alice.01', full: null })).toBe('alice.01');
    expect(parseAccountNames({ lite: { label: enc('alice.01'), chat: undefined }, full: undefined })).toEqual({ lite: 'alice.01', full: null });
    expect(parseAccountNames({ lite: { label: 'alice.01' }, full: { label: { asText: () => 'alice' } } })).toEqual({ lite: 'alice.01', full: 'alice' });
    expect(parseAccountNames(undefined)).toBe(null);
  });

  it('v2 author: dotNS name, else the short key; lookup failures throw', async () => {
    expect(await resolveAuthor(2, pkHex, async () => ({ ok: true, value: { lite: 'alice.01', full: null } }))).toEqual({ name: 'alice.01', source: 'dotns' });
    expect((await resolveAuthor(2, pkHex, async () => ({ ok: true, value: null }))).source).toBe('key');
    await expect(resolveAuthor(2, pkHex, async () => ({ ok: false, problem: { kind: 'failed', detail: 'down' } }))).rejects.toThrow(/down/);
    await expect(resolveAuthor(2, pkHex)).rejects.toThrow(/needs dotNS/);
  });

  it('v2 author: a primary name only when there is no username; if that lookup fails, the short key', async () => {
    const username = async () => ({ ok: true as const, value: { lite: 'alice.01', full: null } });
    const noUsername = async () => ({ ok: true as const, value: null });
    const primary = vi.fn(async () => ({ ok: true as const, value: 'mycoolname.dot' }));
    expect(await resolveAuthor(2, pkHex, username, primary)).toEqual({ name: 'alice.01', source: 'dotns' });
    expect(primary).not.toHaveBeenCalled();
    expect(await resolveAuthor(2, pkHex, noUsername, primary)).toEqual({ name: 'mycoolname', source: 'primary', fullName: 'mycoolname.dot' });
    expect((await resolveAuthor(2, pkHex, noUsername, async () => ({ ok: true, value: null }))).source).toBe('key');
    expect((await resolveAuthor(2, pkHex, noUsername, async () => ({ ok: false, problem: { kind: 'failed', detail: 'down' } }))).source).toBe('key');
  });

  it('primary names: contract address and call data', () => {
    // Alice's well-known key and the address pallet-revive maps it to.
    const alice = hexToBytes('0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d', 32, 'publicKey');
    const address = contractAddress(alice);
    expect(bytesToHex(address)).toBe('0x9621dde636de098b43efb0fa9b61facfe328f99d');
    expect(bytesToHex(nameOfCallData(address))).toBe('0xf5c57382' + '00'.repeat(12) + '9621dde636de098b43efb0fa9b61facfe328f99d');
  });

  it('primary names: reads real contract answers, rejects failed calls and bad data', () => {
    const word = (n: number) => n.toString(16).padStart(64, '0');
    const answer = (hex: string, flags = 0) => ({ result: { success: true, value: { flags, data: new Uint8Array(Buffer.from(hex, 'hex')) } } });
    const text = (s: string) => answer(word(32) + word(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0'));
    // As returned on Paseo for the owner of dotns.paseo.
    expect(parsePrimaryName(answer(`${word(32)}${word(11)}646f746e732e706173656f${'00'.repeat(21)}`))).toBe('dotns.paseo');
    expect(parsePrimaryName(answer(word(32) + word(0)))).toBe(null);
    expect(() => parsePrimaryName(text('mycoolname'))).toThrow(/invalid name/); // no ending
    expect(() => parsePrimaryName(text('Alice .dot'))).toThrow(/invalid name/);
    expect(() => parsePrimaryName(answer(word(32) + word(99)))).toThrow(/cut short/);
    expect(() => parsePrimaryName(answer(''))).toThrow(/too short/);
    expect(() => parsePrimaryName(answer(word(32) + word(0), 1))).toThrow(/reverted/);
    expect(() => parsePrimaryName({ result: { success: false, value: {} } })).toThrow(/failed/);
    expect(() => parsePrimaryName(undefined)).toThrow(/failed/);
  });
});

describe('build config', () => {
  it('reads VITE_* values with defaults', () => {
    const c = parseConfig({ VITE_NETWORK: 'paseo', VITE_PRODUCT_ID: 'publishing.paseo', VITE_DEBUG: '1', VITE_FETCH_TIMEOUT_MS: 'x' });
    expect(c).toMatchObject({ network: 'paseo', productId: 'publishing.paseo', debug: true, fetchTimeoutMs: 60000, shareBaseUrl: '' });
  });
  it('share links: configured base or this origin, always #<cid>', () => {
    expect(shareUrl('bafk', 'https://publishing.paseo.li/')).toBe('https://publishing.paseo.li/#bafk');
    expect(shareUrl('bafk', '', 'http://localhost:5173')).toBe('http://localhost:5173/#bafk');
  });
});

beforeAll(async () => {
  await cryptoWaitReady();
});
