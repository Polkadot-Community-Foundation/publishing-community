import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cryptoWaitReady, sr25519Verify } from '@polkadot/util-crypto';
import { getPublicKey, secretFromSeed, sign } from '@scure/sr25519';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  V1_DOMAIN,
  ReaderError,
  buildSignedMessage,
  bytesToHex,
  hexToBytes,
  openEnvelope,
  parseEnvelope,
} from '../src/envelope.ts';

const fixture = (name: string) => readFileSync(join(__dirname, '../public/articles', name), 'utf8');
const source = (id: string) => readFileSync(join(__dirname, `../content/${id}.md`), 'utf8');
const CURRENT = 'first-article'; // the negative fixtures are made from it
const ARTICLES = [CURRENT];

function expectReaderError(fn: () => unknown, kind: ReaderError['kind']) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ReaderError);
    expect((e as ReaderError).kind).toBe(kind);
    expect((e as ReaderError).message.length).toBeGreaterThan(10);
    return;
  }
  throw new Error(`expected ReaderError(${kind})`);
}

describe('V1 signed message', () => {
  it('uses the exact domain prefix with one trailing zero byte', () => {
    const prefix = new TextEncoder().encode(V1_DOMAIN);
    expect(prefix.length).toBe(31);
    expect(prefix[30]).toBe(0);
    expect(new TextDecoder().decode(prefix.slice(0, 30))).toBe('publish.dot/article/v1/sr25519');
  });

  it('is prefix || 32 key bytes || UTF-8 markdown, unnormalized', () => {
    const pk = new Uint8Array(32).fill(7);
    const md = 'café\r\n日本語 🛰️\n';
    const msg = buildSignedMessage(pk, md);
    const body = new TextEncoder().encode(md);
    expect(msg.length).toBe(31 + 32 + body.length);
    expect(Array.from(msg.slice(31, 63))).toEqual(Array.from(pk));
    expect(Array.from(msg.slice(63))).toEqual(Array.from(body));
  });
});

describe.each(ARTICLES)('%s fixture', (id) => {
  it('verifies and carries the source Markdown byte-for-byte', () => {
    const env = openEnvelope(fixture(`${id}.json`));
    expect(env.markdown).toBe(source(id));
    expect(env.markdown.endsWith('\n')).toBe(true);
    expect(Object.keys(env).sort()).toEqual(['algorithm', 'markdown', 'publicKey', 'signature', 'version']);
  });

  it('also verifies with @polkadot/util-crypto (schnorrkel WASM)', async () => {
    await cryptoWaitReady();
    const env = parseEnvelope(fixture(`${id}.json`));
    const pk = hexToBytes(env.publicKey, 32, 'publicKey');
    const msg = buildSignedMessage(pk, env.markdown);
    expect(sr25519Verify(msg, env.signature, pk)).toBe(true);
    expect(sr25519Verify(buildSignedMessage(pk, env.markdown + ' '), env.signature, pk)).toBe(false);
  });
});

describe('failures', () => {
  it('one changed character fails verification', () => {
    const good = parseEnvelope(fixture(`${CURRENT}.json`));
    const bad = parseEnvelope(fixture('test-tampered.json'));
    expect(bad.signature).toBe(good.signature);
    expect(bad.markdown.length).toBe(good.markdown.length);
    const badChars = [...bad.markdown];
    const diffs = [...good.markdown].filter((c, i) => c !== badChars[i]).length;
    expect(diffs).toBe(1);
    expectReaderError(() => openEnvelope(fixture('test-tampered.json')), 'bad-signature');
  });

  it('a trailing-newline change fails verification', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    const stripped = JSON.stringify({ ...env, markdown: env.markdown.replace(/\n$/, '') });
    expectReaderError(() => openEnvelope(stripped), 'bad-signature');
    const crlf = JSON.stringify({ ...env, markdown: env.markdown.replace(/\n/g, '\r\n') });
    expectReaderError(() => openEnvelope(crlf), 'bad-signature');
  });

  it('a different key fails verification', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    const otherPk = bytesToHex(getPublicKey(secretFromSeed(new Uint8Array(32).fill(9))));
    expectReaderError(() => openEnvelope(JSON.stringify({ ...env, publicKey: otherPk })), 'bad-signature');
  });

  it('malformed JSON', () => expectReaderError(() => openEnvelope(fixture('test-malformed-json.json')), 'malformed-json'));
  it('unsupported version', () =>
    expectReaderError(() => openEnvelope(fixture('test-unsupported-version.json')), 'unsupported-version'));
  it('missing version', () => expectReaderError(() => parseEnvelope('{"markdown":"x"}'), 'invalid-envelope'));
  it('non-object JSON', () => expectReaderError(() => parseEnvelope('[1,2]'), 'invalid-envelope'));

  it('extra or missing fields', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    expectReaderError(() => parseEnvelope(JSON.stringify({ ...env, timestamp: 1 })), 'invalid-envelope');
    const { signature: _s, ...noSig } = env;
    expectReaderError(() => parseEnvelope(JSON.stringify(noSig)), 'invalid-envelope');
  });

  it('unsupported algorithm', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    expectReaderError(() => parseEnvelope(JSON.stringify({ ...env, algorithm: 'ed25519' })), 'unsupported-algorithm');
  });

  it('badly encoded key or signature', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    expectReaderError(() => parseEnvelope(JSON.stringify({ ...env, publicKey: '0x1234' })), 'invalid-envelope');
    expectReaderError(() => parseEnvelope(JSON.stringify({ ...env, signature: env.signature.slice(2) })), 'invalid-envelope');
  });

  it('a garbage signature of the right length is a failure, not a crash', () => {
    const env = parseEnvelope(fixture('first-article.json'));
    expectReaderError(() => openEnvelope(JSON.stringify({ ...env, signature: '0x' + 'ff'.repeat(64) })), 'bad-signature');
  });
});

describe('round trip', () => {
  let secret: Uint8Array;
  beforeAll(() => {
    secret = secretFromSeed(new Uint8Array(32).fill(1));
  });
  it('signs and verifies arbitrary Unicode with CRLF and no final newline', () => {
    const pk = getPublicKey(secret);
    const markdown = '# Ünïcødé\r\n\r\n— “quotes” 🧪';
    const signature = bytesToHex(sign(secret, buildSignedMessage(pk, markdown)));
    const env = openEnvelope(JSON.stringify({ version: 1, algorithm: 'sr25519', publicKey: bytesToHex(pk), markdown, signature }));
    expect(env.markdown).toBe(markdown);
  });
});
