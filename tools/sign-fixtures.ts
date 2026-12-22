// Signs every content/<id>.md with a LOCAL TEST KEY into public/articles/<id>.json,
// then writes the negative QA fixtures from the sample article. Not part of the reader bundle.
//
//   npm run sign            sign once; keeps an existing envelope that still verifies
//   npm run sign -- --force re-sign everything (new randomized signatures)
//
// The test key is derived from a fixed, public string. It is for local fixtures only.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openEnvelope, type Envelope } from '../src/envelope.ts';
import { CURRENT_ARTICLE_ID } from '../src/loadArticle.ts';
import { createEnvelope, envelopeToJson, testKey } from '../src/publish/signing.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(root, 'content');
const OUT = join(root, 'public/articles');

const force = process.argv.includes('--force');

// Same key as the publish utility's "Local test key" (src/publish/signing.ts).
const key = await testKey();
const publicKeyHex = key.publicKeyHex;

const write = (name: string, body: string) => {
  writeFileSync(join(OUT, name), body);
  console.log(`wrote public/articles/${name}`);
};
const toJson = (v: unknown) => JSON.stringify(v, null, 2) + '\n'; // for the deliberately broken fixtures

function signArticle(id: string): Envelope {
  // Decode strictly and keep a BOM if present: the signed text must be byte-exact.
  const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(CONTENT, `${id}.md`)));
  const outPath = join(OUT, `${id}.json`);
  if (!force && existsSync(outPath)) {
    try {
      const existing = openEnvelope(readFileSync(outPath, 'utf8'));
      if (existing.markdown === markdown && existing.publicKey === publicKeyHex) {
        console.log(`${id}.json already signs the current Markdown; keeping it.`);
        return existing;
      }
    } catch {
      /* fall through and re-sign */
    }
  }
  const env = createEnvelope(key, markdown); // verified through the reader's parser
  write(`${id}.json`, envelopeToJson(env));
  return env;
}

const ids = readdirSync(CONTENT)
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.slice(0, -3));
const envelopes = new Map(ids.map((id) => [id, signArticle(id)]));

// --- Negative fixtures, from the current article ---
const current = envelopes.get(CURRENT_ARTICLE_ID);
if (!current) throw new Error(`content/${CURRENT_ARTICLE_ID}.md is missing`);

// Exactly one character changed (a lowercase ASCII letter uppercased, mid-article), signature kept.
const md = current.markdown;
let at = Math.floor(md.length / 2);
while (at < md.length && !/[a-z]/.test(md[at])) at++;
if (at >= md.length) throw new Error('no character to tamper with');
const tampered = md.slice(0, at) + md[at].toUpperCase() + md.slice(at + 1);
write('test-tampered.json', toJson({ ...current, markdown: tampered }));
const ctx = (s: string) => JSON.stringify(s.slice(Math.max(0, at - 20), at + 20));
console.log(`  tampered char ${at}: ${ctx(md)} → ${ctx(tampered)}`);

write('test-unsupported-version.json', toJson({ ...current, version: 99 }));

// Truncated mid-file: not parseable.
const full = toJson(current);
write('test-malformed-json.json', full.slice(0, Math.floor(full.length / 2)));

console.log(`\nsigned by test key ${publicKeyHex}`);
for (const [id, env] of envelopes) {
  console.log(`  ${id}: ${new TextEncoder().encode(env.markdown).length} bytes, final newline: ${env.markdown.endsWith('\n')}`);
}
