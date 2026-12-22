// How long a published article stays on Bulletin, and whether it needs keeping alive. Pure.
//
// Bulletin deletes an upload RetentionPeriod blocks (≈14 days) after the block it was stored in,
// unless it's renewed. An article is several uploads: its signed file and each ipfs:// image, each
// with its own clock, so the article lasts as long as its earliest-expiring part.
//
//   expiresAt  = TransactionByContentHash(hash).block + RetentionPeriod
//   keptUntil  = expiresAt (+ RetentionPeriod if a paid renewal is registered)
//              ≈ Timestamp.Now + (keptUntil − System.Number) × 6 s
//
// Keeping it alive happens in grugrenew (a separate app): we only link there with the article's id,
// and it finds the images itself.
import { hashFromCid } from './cid.ts';
import { cidFromImageSrc } from './images.ts';
import { imageSources } from './markdown.ts';

export const BLOCK_MS = 6_000;
/** Amber from here on: "renew soon". */
export const SOON_DAYS = 7;
/** Red from here on: "renew now". Matches grugrenew's default window. */
export const URGENT_DAYS = 3;

/** What the chain says about one upload. */
export interface EntrySnapshot {
  /** TransactionByContentHash: (block, index) of the current copy, or null if it's gone. */
  position: readonly [number, number] | null;
  /** A paid renewal is registered (DataRenewal.Renewals(hash).paid). */
  paid: boolean;
  retention: number;
  nowBlock: number;
  nowMs: number;
}

export interface EntryRetention {
  hash: string;
  live: boolean;
  keptUntil: Date | null;
  renewed: boolean;
}

export function entryRetention(hash: string, s: EntrySnapshot): EntryRetention {
  if (!s.position) return { hash, live: false, keptUntil: null, renewed: false };
  const expiresAt = s.position[0] + s.retention;
  const until = s.paid ? expiresAt + s.retention : expiresAt;
  return { hash, live: true, keptUntil: new Date(s.nowMs + (until - s.nowBlock) * BLOCK_MS), renewed: s.paid };
}

export type RetentionLevel = 'ok' | 'soon' | 'urgent' | 'unknown';

export interface ArticleRetention {
  level: RetentionLevel;
  /** Earliest kept-until over the parts still stored. */
  keptUntil: Date | null;
  /** Parts already gone from Bulletin (an image that expired). */
  missing: number;
  total: number;
}

export function articleRetention(entries: EntryRetention[], now: Date = new Date()): ArticleRetention {
  const total = entries.length;
  const missing = entries.filter((e) => !e.live).length;
  const dates = entries.flatMap((e) => (e.keptUntil ? [e.keptUntil.getTime()] : []));
  const keptUntil = dates.length ? new Date(Math.min(...dates)) : null;
  if (!keptUntil) return { level: total ? 'urgent' : 'unknown', keptUntil, missing, total };
  const days = (keptUntil.getTime() - now.getTime()) / 86_400_000;
  const level: RetentionLevel = missing > 0 || days <= URGENT_DAYS ? 'urgent' : days <= SOON_DAYS ? 'soon' : 'ok';
  return { level, keptUntil, missing, total };
}

/** The article's own hash first, then each ipfs:// image once, as 0x hex. */
export function articleHashes(articleCid: string, markdown: string): string[] {
  const out: string[] = [];
  const add = (cid: string | null) => {
    const hash = cid ? hashFromCid(cid) : null;
    if (hash && !out.includes(hash)) out.push(hash);
  };
  add(articleCid);
  for (const src of imageSources(markdown)) add(cidFromImageSrc(src));
  return out;
}

/** grugrenew's "keep this alive" link for an article, or null when no grugrenew is configured. */
export function grugLink(base: string, articleCid: string): string | null {
  if (!base) return null;
  return `${base.replace(/#.*$/, '')}#renew/${encodeURIComponent(articleCid)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "23 Dec (≈13 days)", "11 Dec (≈5 hours)". */
export function formatKeptUntil(date: Date, now: Date = new Date()): string {
  const hours = (date.getTime() - now.getTime()) / 3_600_000;
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  if (hours <= 0) return `${day} (passed)`;
  if (hours < 48) {
    const n = Math.max(1, Math.round(hours));
    return `${day} (≈${n} hour${n === 1 ? '' : 's'})`;
  }
  return `${day} (≈${Math.round(hours / 24)} days)`;
}
