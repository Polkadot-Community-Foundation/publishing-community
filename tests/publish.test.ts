import { describe, expect, it } from 'vitest';
import { openEnvelope, parseEnvelope } from '../src/envelope.ts';
import { articleIdFor, checkArticle, decodeMarkdownFile, FileProblem, MAX_BYTES } from '../src/publish/markdownFile.ts';
import { createEnvelope, envelopeToJson, sessionKey, testKey } from '../src/publish/signing.ts';

const enc = (s: string) => new TextEncoder().encode(s);

describe('decodeMarkdownFile', () => {
  it('keeps the text byte-exact: BOM, CRLF and no final newline', () => {
    const text = '﻿# Café\r\n\r\nLine two';
    const info = decodeMarkdownFile('a.md', enc(text));
    expect(info.markdown).toBe(text);
    expect(info.bom).toBe(true);
    expect(info.lineEndings).toBe('CRLF');
    expect(info.finalNewline).toBe(false);
    expect(info.bytes).toBe(enc(text).length);
  });

  it('reports LF and mixed line endings', () => {
    expect(decodeMarkdownFile('a.md', enc('a\nb\n')).lineEndings).toBe('LF');
    expect(decodeMarkdownFile('a.md', enc('a\r\nb\n')).lineEndings).toBe('mixed');
    expect(decodeMarkdownFile('a.md', enc('one line')).lineEndings).toBe('none');
  });

  it('rejects the wrong type, empty, whitespace-only, too large and non-UTF-8 files', () => {
    const fails = (name: string, data: Uint8Array) => expect(() => decodeMarkdownFile(name, data)).toThrow(FileProblem);
    fails('photo.png', enc('# hi'));
    fails('a.md', new Uint8Array());
    fails('a.md', enc('  \n\t\n'));
    fails('a.md', new Uint8Array(MAX_BYTES + 1).fill(0x61));
    fails('a.md', new Uint8Array([0x23, 0x20, 0xff, 0xfe]));
  });
});

describe('checkArticle', () => {
  it('finds the title and notes blocked links and a missing title (images are checked by the page)', () => {
    const ok = checkArticle('# Hello\n\nText.\n', 'x');
    expect(ok.title).toBe('Hello');
    expect(ok.notes).toEqual([]);

    const c = checkArticle('Intro\n\n![a](https://x/a.png) ![b](https://x/b.png)\n\n[x](javascript:alert(1))\n', 'x');
    expect(c.title).toBeNull();
    expect(c.notes).toHaveLength(2);
    expect(c.notes.join(' ')).toMatch(/No “# Title”/);
    expect(c.notes.join(' ')).toMatch(/1 link uses/);
  });

  it('makes a file-name-friendly id', () => {
    expect(articleIdFor('Polkadot Roundup 2025', 'x.md')).toBe('polkadot-roundup-2025');
    expect(articleIdFor('Café — Notes!', 'x.md')).toBe('cafe-notes');
    expect(articleIdFor(null, 'My Draft.markdown')).toBe('my-draft');
    expect(articleIdFor('日本語', 'x.md')).toBe('article');
  });
});

describe('signing', () => {
  it('the test key is the fixtures key', async () => {
    expect((await testKey()).publicKeyHex).toBe('0x36c636adb46ef3b963ce7b610acf8edd57d90cf59c8d19ebbf897451b4a9ee45');
  });

  it('creates envelopes the reader accepts, with the text unchanged', () => {
    const key = sessionKey();
    const markdown = '﻿# Ünïcødé\r\n\r\n— “quotes” 🧪';
    const json = envelopeToJson(createEnvelope(key, markdown));
    expect(json.endsWith('\n')).toBe(true);
    const env = openEnvelope(json);
    expect(env.markdown).toBe(markdown);
    expect(env.publicKey).toBe(key.publicKeyHex);
    expect(Object.keys(parseEnvelope(json))).toEqual(['version', 'algorithm', 'publicKey', 'markdown', 'signature']);
  });

  it('session keys are random', () => {
    expect(sessionKey().publicKeyHex).not.toBe(sessionKey().publicKeyHex);
  });
});
