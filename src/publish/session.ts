// Session state machine for /publish: which accounts can publish, and as whom. Pure: the page
// calls the Backend, turns each result into an event, and applies sessionNext.
//
//   product:   loading ─▶ ready | failed
//   identity:  idle ─menu opened─▶ loading ─username─▶ resolving ─owner─▶ ready
//                                     │                                 └▶ failed
//                                     ├─NotConnected─▶ needsLogin ─▶ loggingIn ─▶ loading (ask again)
//                                     ├─denied──────▶ denied
//                                     └─other───────▶ failed
// Identity is only asked for when the Publish menu opens, so landing never prompts in dot.li.
//
// dot.li gives us the username, full ("alice") or lite ("alice.01"), but not its key: the page
// resolves the owner on the People chain (Resources.UsernameOwnerOf) and signs with that.
import type { LoginResult } from '../host/backend.ts';
import { problemMessage, type Outcome, type Problem } from '../host/problems.ts';
import { shortKey } from '../identity.ts';
import type { Account } from '../host/backend.ts';

export type ProductSlot =
  | { s: 'loading' }
  | { s: 'ready'; publicKey: string }
  | { s: 'failed'; problem: Problem };

export type IdentitySlot =
  | { s: 'idle' }
  | { s: 'loading' }
  | { s: 'needsLogin' }
  | { s: 'loggingIn' }
  | { s: 'denied' }
  | { s: 'resolving'; username: string }
  | { s: 'ready'; publicKey: string; username: string }
  | { s: 'failed'; problem: Problem; username?: string };

export interface Session {
  backend: 'checking' | 'host' | 'local';
  product: ProductSlot;
  identity: IdentitySlot;
}

export const initialSession: Session = { backend: 'checking', product: { s: 'loading' }, identity: { s: 'idle' } };

export type SessionEvent =
  | { type: 'backend'; kind: 'host' | 'local' }
  | { type: 'product'; result: Outcome<string> }
  | { type: 'identityRequested' }
  | { type: 'username'; result: Outcome<string> }
  | { type: 'loginStarted' }
  | { type: 'login'; result: Outcome<LoginResult> }
  | { type: 'owner'; username: string; result: Outcome<string> };

export function sessionNext(state: Session, event: SessionEvent): Session {
  switch (event.type) {
    case 'backend':
      return { ...state, backend: event.kind };

    case 'product':
      return {
        ...state,
        product: event.result.ok ? { s: 'ready', publicKey: event.result.value } : { s: 'failed', problem: event.result.problem },
      };

    case 'identityRequested':
      return state.identity.s === 'idle' ? { ...state, identity: { s: 'loading' } } : state;

    case 'username': {
      if (event.result.ok) {
        return { ...state, identity: { s: 'resolving', username: event.result.value } };
      }
      const { problem } = event.result;
      if (problem.kind === 'notConnected') return { ...state, identity: { s: 'needsLogin' } };
      if (problem.kind === 'permissionDenied' || problem.kind === 'rejected') return { ...state, identity: { s: 'denied' } };
      return { ...state, identity: { s: 'failed', problem } };
    }

    case 'loginStarted':
      return state.identity.s === 'needsLogin' ? { ...state, identity: { s: 'loggingIn' } } : state;

    case 'login': {
      if (state.identity.s !== 'loggingIn') return state;
      if (!event.result.ok) {
        const { problem } = event.result;
        return { ...state, identity: problem.kind === 'rejected' ? { s: 'needsLogin' } : { s: 'failed', problem } };
      }
      return { ...state, identity: event.result.value === 'Rejected' ? { s: 'needsLogin' } : { s: 'loading' } };
    }

    case 'owner': {
      // Ignore a late answer for a username we're no longer resolving.
      if (state.identity.s !== 'resolving' || state.identity.username !== event.username) return state;
      return {
        ...state,
        identity: event.result.ok
          ? { s: 'ready', publicKey: event.result.value, username: event.username }
          : { s: 'failed', problem: event.result.problem, username: event.username },
      };
    }
  }
}

/** One row of the "Publish as" menu, derived from the session. */
export interface MenuEntry {
  account: Account;
  /** 'publish' signs and publishes; 'login' asks dot.li to sign in; null = not clickable. */
  action: 'publish' | 'login' | null;
  name: string;
  /** The name is a public key (mono font, no initials on the avatar). */
  keyOnly: boolean;
  /** For the avatar colour; null shows a neutral avatar. */
  publicKey: string | null;
  hint: string;
}

export function menuEntry(account: Account, session: Session): MenuEntry {
  if (account === 'product') {
    const p = session.product;
    if (p.s === 'ready') {
      return { account, action: 'publish', name: shortKey(p.publicKey), keyOnly: true, publicKey: p.publicKey, hint: 'Product account · shown as a key, no name' };
    }
    const hint = p.s === 'failed' ? `Product account · ${problemMessage(p.problem)}` : 'Product account';
    return { account, action: null, name: p.s === 'loading' ? 'Loading…' : 'Unavailable', keyOnly: false, publicKey: null, hint };
  }

  const i = session.identity;
  const base = { account, keyOnly: false, publicKey: null };
  switch (i.s) {
    case 'ready':
      return { ...base, action: 'publish', name: i.username, publicKey: i.publicKey, hint: 'Identity account · your name is shown' };
    case 'idle':
    case 'loading':
      return { ...base, action: null, name: 'Loading…', hint: 'Identity account' };
    case 'resolving':
      return { ...base, action: null, name: i.username, hint: 'Looking up your account…' };
    case 'needsLogin':
      return { ...base, action: 'login', name: 'Sign in to dot.li', hint: 'To publish with your name' };
    case 'loggingIn':
      return { ...base, action: null, name: 'Signing in…', hint: 'Continue in dot.li' };
    case 'denied':
      return { ...base, action: null, name: 'Name not shared', hint: 'dot.li didn’t share your identity with this app' };
    case 'failed':
      return { ...base, action: null, name: i.username ?? 'Identity account', hint: problemMessage(i.problem) };
  }
}
