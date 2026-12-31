// Publish state machine: one run per attempt. Pure: the page performs each step with the
// Backend and feeds the result back as an event.
//
//   idle ─start─▶ [uploadingImages ─all uploaded─▶] signing ─signature─▶ (verify v2, pure) ─▶ uploading ─uploaded─▶ published
//                    │                                          └─fails─▶ failed
//   uploadingImages ─imageFailed─▶ imagesFailed ─retry (images already stored are skipped)─▶ uploadingImages
//                   └─imageFailed(rejected)─▶ idle ("Upload cancelled")
//                    ├─signFailed(rejected)─▶ idle ("Signing cancelled")
//                    └─signFailed(other)───▶ failed
//   uploading ─uploadFailed─▶ uploadFailed ─retry (same envelope, no new signature)─▶ uploading
// With account 'external', `signing` lasts until the author pastes a signature (checked before it
// gets here, so a wrong paste stays in `signing`) or cancels.
import { verify } from '@scure/sr25519';
import { cidFromHash } from '../cid.ts';
import {
  hexToBytes,
  isWrapped,
  openEnvelope,
  ReaderError,
  v2SigningPayload,
  type Envelope,
} from '../envelope.ts';
import type { Account } from '../host/backend.ts';
import { problemMessage, type Outcome, type Problem } from '../host/problems.ts';
import { envelopeToJson } from './signing.ts';

/** 'external': a key held in another wallet; the author pastes its signature (external.ts). */
export type PublishAccount = Account | 'external';

export interface SignedArticle {
  envelope: Envelope;
  /** The exact file that is uploaded. */
  json: string;
}

export type PublishState =
  | { s: 'idle'; notice: string | null }
  | { s: 'uploadingImages'; account: PublishAccount; done: number; total: number }
  | { s: 'imagesFailed'; account: PublishAccount; done: number; total: number; problem: Problem }
  | { s: 'signing'; account: PublishAccount }
  | { s: 'uploading'; account: PublishAccount; signed: SignedArticle; attempt: number }
  | { s: 'uploadFailed'; account: PublishAccount; signed: SignedArticle; attempt: number; problem: Problem }
  | { s: 'published'; account: PublishAccount; signed: SignedArticle; hash: string; cid: string; at: string }
  | { s: 'failed'; message: string; detail: string };

export const initialPublish: PublishState = { s: 'idle', notice: null };

export type PublishEvent =
  /** `images`: how many images must be uploaded before the article is signed. */
  | { type: 'start'; account: PublishAccount; images: number }
  | { type: 'imageUploaded' }
  | { type: 'imageFailed'; problem: Problem }
  | { type: 'signature'; publicKey: string; markdown: string; signature: string }
  | { type: 'signFailed'; problem: Problem }
  | { type: 'uploaded'; hash: string; at: string }
  | { type: 'uploadFailed'; problem: Problem }
  | { type: 'retry' }
  | { type: 'reset' };

export function publishNext(state: PublishState, event: PublishEvent): PublishState {
  switch (event.type) {
    case 'start':
      if (state.s !== 'idle' && state.s !== 'failed' && state.s !== 'imagesFailed') return state;
      return event.images > 0
        ? { s: 'uploadingImages', account: event.account, done: 0, total: event.images }
        : { s: 'signing', account: event.account };

    case 'imageUploaded': {
      if (state.s !== 'uploadingImages') return state;
      const done = state.done + 1;
      return done >= state.total ? { s: 'signing', account: state.account } : { ...state, done };
    }

    case 'imageFailed':
      if (state.s !== 'uploadingImages') return state;
      return event.problem.kind === 'rejected'
        ? { s: 'idle', notice: 'Upload cancelled. Nothing was published.' }
        : { ...state, s: 'imagesFailed', problem: event.problem };

    case 'signature': {
      if (state.s !== 'signing') return state;
      const built = buildSignedArticle(event.publicKey, event.markdown, event.signature);
      if (!built.ok) return { s: 'failed', message: 'The signature didn’t verify, so nothing was published.', detail: built.problem.detail };
      return { s: 'uploading', account: state.account, signed: built.value, attempt: 1 };
    }

    case 'signFailed':
      if (state.s !== 'signing') return state;
      return event.problem.kind === 'rejected'
        ? { s: 'idle', notice: 'Signing was cancelled. Nothing was published.' }
        : { s: 'failed', message: `Signing failed. ${problemMessage(event.problem)}`, detail: event.problem.detail };

    case 'uploaded': {
      if (state.s !== 'uploading') return state;
      let cid: string;
      try {
        cid = cidFromHash(event.hash);
      } catch {
        return { s: 'failed', message: 'dot.li stored the article but returned an id this page can’t read.', detail: event.hash };
      }
      return { s: 'published', account: state.account, signed: state.signed, hash: event.hash, cid, at: event.at };
    }

    case 'uploadFailed':
      return state.s === 'uploading' ? { ...state, s: 'uploadFailed', problem: event.problem } : state;

    case 'retry':
      if (state.s === 'imagesFailed') return { s: 'uploadingImages', account: state.account, done: state.done, total: state.total };
      return state.s === 'uploadFailed' ? { s: 'uploading', account: state.account, signed: state.signed, attempt: state.attempt + 1 } : state;

    case 'reset':
      return isBusy(state) ? state : initialPublish;
  }
}

/** True while a step is running (no file replacement, no new attempt). */
export function isBusy(state: PublishState): boolean {
  return state.s === 'uploadingImages' || state.s === 'signing' || state.s === 'uploading';
}

/** A host may return a 65-byte MultiSignature (0x01 = sr25519 prefix); keep the 64-byte signature. */
export function normalizeSignature(hex: string): Outcome<string> {
  const clean = hex.toLowerCase();
  if (/^0x[0-9a-f]{128}$/.test(clean)) return { ok: true, value: clean };
  if (/^0x01[0-9a-f]{128}$/.test(clean)) return { ok: true, value: `0x${clean.slice(4)}` };
  return { ok: false, problem: { kind: 'failed', detail: `Unexpected signature format (${(clean.length - 2) / 2} bytes): ${clean.slice(0, 20)}…` } };
}

/**
 * Which message a signature actually verifies against. 'expected' is the v2 payload we sent;
 * the others pin down host behaviour when it doesn't (e.g. a host that wraps twice).
 */
export function diagnoseSignature(publicKeyHex: string, markdown: string, signatureHex: string): 'expected' | 'inner' | 'double-wrapped' | 'none' {
  const pk = hexToBytes(publicKeyHex, 32, 'publicKey');
  const sig = hexToBytes(signatureHex, 64, 'signature');
  const sent = v2SigningPayload(pk, markdown);
  const inner = sent.slice(7, sent.length - 8); // without "<Bytes>" / "</Bytes>"
  const doubled = new Uint8Array([...new TextEncoder().encode('<Bytes>'), ...sent, ...new TextEncoder().encode('</Bytes>')]);
  const ok = (msg: Uint8Array) => {
    try {
      return verify(msg, sig, pk);
    } catch {
      return false;
    }
  };
  if (ok(sent)) return 'expected';
  if (!isWrapped(inner) && ok(inner)) return 'inner';
  if (ok(doubled)) return 'double-wrapped';
  return 'none';
}

/** Build the v2 envelope and verify it with the reader's own parser. Pure. */
export function buildSignedArticle(publicKeyHex: string, markdown: string, signatureHex: string): Outcome<SignedArticle> {
  const sig = normalizeSignature(signatureHex);
  if (!sig.ok) return sig;
  const envelope: Envelope = { version: 2, algorithm: 'sr25519', publicKey: publicKeyHex.toLowerCase(), markdown, signature: sig.value };
  const json = envelopeToJson(envelope);
  try {
    return { ok: true, value: { envelope: openEnvelope(json), json } };
  } catch (e) {
    const why = e instanceof ReaderError ? `${e.message} ${e.detail ?? ''}` : String(e);
    let diagnosis = 'unknown';
    try {
      diagnosis = diagnoseSignature(publicKeyHex, markdown, sig.value);
    } catch {
      /* keep 'unknown' */
    }
    return { ok: false, problem: { kind: 'failed', detail: `${why.trim()} Signature verifies against: ${diagnosis}.` } };
  }
}

/** The bytes sent to dot.li for signing (exported so the page logs exactly what it sends). */
export function signingPayload(publicKeyHex: string, markdown: string): Uint8Array {
  return v2SigningPayload(hexToBytes(publicKeyHex, 32, 'publicKey'), markdown);
}

