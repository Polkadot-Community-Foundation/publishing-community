// How long an article stays on Bulletin: the pure parts (expiry maths, the article's parts, the
// colour level, the grugrenew link).
import { describe, expect, it } from 'vitest';
import { cidFromHash } from '../src/cid.ts';
import {
  articleHashes,
  articleRetention,
  entryRetention,
  formatKeptUntil,
  grugLink,
  type EntryRetention,
} from '../src/retention.ts';

const H = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(32)}`;
const snap = { retention: 201_600, nowBlock: 3_120_000, nowMs: Date.UTC(2026, 11, 10, 12) };
const DAY = 86_400_000;
const now = new Date(snap.nowMs);
const live = (hash: string, daysLeft: number): EntryRetention => ({ hash, live: true, keptUntil: new Date(now.getTime() + daysLeft * DAY), renewed: false });

describe('entryRetention', () => {
  it('stored block + retention, at 6 s per block', () => {
    const e = entryRetention(H(1), { ...snap, position: [3_112_472, 1], paid: false });
    expect(e.live).toBe(true);
    // 3_112_472 + 201_600 − 3_120_000 = 194_072 blocks ≈ 13.5 days
    expect(e.keptUntil!.getTime()).toBe(snap.nowMs + 194_072 * 6_000);
  });
  it('a paid renewal adds one more period', () => {
    const plain = entryRetention(H(1), { ...snap, position: [3_112_472, 1], paid: false });
    const paid = entryRetention(H(1), { ...snap, position: [3_112_472, 1], paid: true });
    expect(paid.keptUntil!.getTime() - plain.keptUntil!.getTime()).toBe(201_600 * 6_000);
    expect(paid.renewed).toBe(true);
  });
  it('no position: gone', () => {
    expect(entryRetention(H(1), { ...snap, position: null, paid: false })).toEqual({ hash: H(1), live: false, keptUntil: null, renewed: false });
  });
});

describe('articleRetention', () => {
  it('green, amber, red by the earliest part', () => {
    expect(articleRetention([live(H(1), 12), live(H(2), 10)], now)).toMatchObject({ level: 'ok', missing: 0, total: 2 });
    expect(articleRetention([live(H(1), 12), live(H(2), 6)], now).level).toBe('soon');
    expect(articleRetention([live(H(1), 2), live(H(2), 12)], now).level).toBe('urgent');
    expect(articleRetention([live(H(1), 12), live(H(2), 6)], now).keptUntil!.getTime()).toBe(now.getTime() + 6 * DAY);
  });
  it('a missing image is red even if the rest is fine', () => {
    const gone: EntryRetention = { hash: H(2), live: false, keptUntil: null, renewed: false };
    expect(articleRetention([live(H(1), 12), gone], now)).toMatchObject({ level: 'urgent', missing: 1, total: 2 });
  });
  it('nothing to go on: unknown', () => {
    expect(articleRetention([], now).level).toBe('unknown');
  });
});

describe('articleHashes', () => {
  it('the article, then each ipfs:// image once; web and local images are ignored', () => {
    const article = cidFromHash(H(1));
    const md = `# T\n\n![a](ipfs://${cidFromHash(H(2))})\n![b](ipfs://${cidFromHash(H(3))})\n![a](ipfs://${cidFromHash(H(2))})\n![web](https://example.com/x.png)\n![local](pic.png)`;
    expect(articleHashes(article, md)).toEqual([H(1), H(2), H(3)]);
  });
});

describe('grugLink and formatKeptUntil', () => {
  it('links to grugrenew with the article id only', () => {
    expect(grugLink('https://grugrenew.paseo/', 'bafk2bzaabc')).toBe('https://grugrenew.paseo/#renew/bafk2bzaabc');
    expect(grugLink('', 'bafk2bzaabc')).toBeNull();
  });
  it('days, then hours under two days', () => {
    expect(formatKeptUntil(new Date(2026, 11, 23, 22), new Date(2026, 11, 10, 9))).toBe('23 Dec (≈14 days)');
    expect(formatKeptUntil(new Date(2026, 11, 10, 14), new Date(2026, 11, 10, 9))).toBe('10 Dec (≈5 hours)');
  });
});
