// Results and errors from the host (dot.li) in one plain shape, so the state machines never see
// TruAPI's nested error values. Pure.

export type ProblemKind =
  /** The user said no in dot.li (or the paired phone disconnected). */
  | 'rejected'
  /** A permission is missing or was declined. */
  | 'permissionDenied'
  /** No account is connected in dot.li. */
  | 'notConnected'
  /** This dot.li doesn't support the call. */
  | 'unsupported'
  /** Not running inside dot.li, or the host isn't answering. */
  | 'unavailable'
  /** Nothing found (e.g. no owner for a username). */
  | 'notFound'
  /** Anything else. */
  | 'failed';

export interface Problem {
  kind: ProblemKind;
  /** Raw detail for the diagnostics log. */
  detail: string;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; problem: Problem };

export const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const fail = (kind: ProblemKind, detail: string): Outcome<never> => ({ ok: false, problem: { kind, detail } });

const DOMAIN_KINDS: Record<string, ProblemKind> = {
  Rejected: 'rejected',
  PermissionDenied: 'permissionDenied',
  NotConnected: 'notConnected',
  NotFound: 'notFound',
};

/**
 * TruAPI call errors look like
 *   { tag: 'Domain', value: { tag: 'V1', value: { tag: 'Rejected' } } }
 *   { tag: 'Denied' } | { tag: 'Unsupported' } | { tag: 'Cancelled' } | { tag: 'HostFailure', value: { reason } } …
 * Anything else (a thrown Error, a timeout) becomes 'failed' with its text.
 */
export function problemFrom(error: unknown): Problem {
  const detail = describe(error);
  if (!error || typeof error !== 'object' || !('tag' in error)) return { kind: 'failed', detail };
  const e = error as { tag: string; value?: unknown };
  switch (e.tag) {
    case 'Denied':
      return { kind: 'permissionDenied', detail };
    case 'Unsupported':
      return { kind: 'unsupported', detail };
    case 'Cancelled':
      return { kind: 'rejected', detail };
    case 'Domain': {
      const versioned = e.value as { value?: { tag?: string } } | undefined;
      const tag = versioned?.value?.tag ?? '';
      return { kind: DOMAIN_KINDS[tag] ?? 'failed', detail };
    }
    default:
      return { kind: 'failed', detail };
  }
}

/**
 * True when a failed preimage.submit says the Bulletin allowance is missing or was refused, so
 * asking for it (resourceAllocation.request, which always shows a popup) might help. A declined
 * permission or the user cancelling is not an allowance problem.
 */
export function isAllowanceProblem(problem: Problem): boolean {
  if (problem.kind === 'rejected' || problem.kind === 'permissionDenied') return false;
  if (/permission denied/i.test(problem.detail)) return false;
  return /allowance|authori[sz]ation/i.test(problem.detail);
}

/** Readable one-line description of any error value, for logs. */
export function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  try {
    return JSON.stringify(error, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return String(error);
  }
}

/** A short sentence for the UI. */
export function problemMessage(p: Problem): string {
  switch (p.kind) {
    case 'rejected':
      return 'Cancelled in dot.li.';
    case 'permissionDenied':
      return 'dot.li didn’t allow this. Check the app’s permissions in dot.li.';
    case 'notConnected':
      return 'No account is connected in dot.li.';
    case 'unsupported':
      return 'This version of dot.li doesn’t support this yet.';
    case 'unavailable':
      return 'dot.li isn’t available. Open this page in dot.li.';
    case 'notFound':
      return 'Not found.';
    default:
      return 'Something went wrong.';
  }
}
