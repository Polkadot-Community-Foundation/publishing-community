// A small clock in the author bar that says how long the article stays on Bulletin:
//   green  kept for a while yet          amber  expires within a week
//   red    renew now, or a part is gone   grey   can't tell here (no Bulletin chain from the host)
// Tapping it opens a short card; when red, the card links to grugrenew, which keeps the article and
// its images alive (it only stores again in the last few days, so amber has no link yet). Publish
// itself never signs or uploads anything for this.
import { CONFIG } from './config.ts';
import { trace } from './debugLog.ts';
import { getBackend } from './host/backend.ts';
import {
  articleHashes,
  articleRetention,
  formatKeptUntil,
  grugLink,
  SOON_DAYS,
  URGENT_DAYS,
  type ArticleRetention,
  type RetentionLevel,
} from './retention.ts';

const ICON_CLOCK = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8" stroke-width="1.5"/><path d="M12 8v4.2l2.6 1.6" stroke-width="1.5"/></svg>`;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

type Unknown = 'checking' | 'no-chain' | 'local' | 'failed';

interface View {
  level: RetentionLevel;
  tip: string;
  title: string;
  body: string;
  link: boolean;
}

function viewFor(r: ArticleRetention): View {
  const when = r.keptUntil ? formatKeptUntil(r.keptUntil) : '';
  if (r.missing > 0) {
    const gone = r.missing === 1 ? '1 of its files is' : `${r.missing} of its files are`;
    return {
      level: 'urgent',
      tip: 'Part of this article is gone',
      title: `${gone} already gone`,
      body: 'Bulletin deletes uploads about 14 days after they’re stored unless someone renews them. Keep the rest alive, and ask the author to publish the missing images again.',
      link: r.missing < r.total,
    };
  }
  if (r.level === 'urgent')
    return {
      level: 'urgent',
      tip: `Expires ${when} · renew now`,
      title: `Expires around ${when}`,
      body: 'Bulletin deletes uploads about 14 days after they’re stored. Anyone can keep this article and its images alive.',
      link: true,
    };
  if (r.level === 'soon')
    return {
      level: 'soon',
      tip: `Expires ${when}`,
      title: `Kept until ${when}`,
      body: `Bulletin deletes uploads about 14 days after they’re stored. In its last ${URGENT_DAYS} days, anyone can keep it alive from here.`,
      // grugrenew only stores again in the last URGENT_DAYS (earlier wastes paid time), so no link yet.
      link: false,
    };
  return {
    level: 'ok',
    tip: `Kept until ${when}`,
    title: `Kept until ${when}`,
    body: `Bulletin keeps uploads about 14 days unless they’re renewed. Nothing to do yet: check back in the last ${SOON_DAYS} days.`,
    link: false,
  };
}

const UNKNOWN: Record<Unknown, View> = {
  checking: { level: 'unknown', tip: 'Checking how long it’s kept…', title: 'Checking…', body: 'Reading Bulletin.', link: false },
  'no-chain': {
    level: 'unknown',
    tip: 'Can’t check how long it’s kept here',
    title: 'Can’t check how long it’s kept',
    body: 'This dot.li isn’t offering apps the Bulletin chain. Switch Settings → backend to a light-client option to see it.',
    link: false,
  },
  local: { level: 'unknown', tip: 'Expiry: only inside dot.li', title: 'Only inside dot.li', body: 'Local development has no Bulletin connection.', link: false },
  failed: { level: 'unknown', tip: 'Couldn’t check how long it’s kept', title: 'Couldn’t check how long it’s kept', body: 'Reading Bulletin failed. Try again later.', link: false },
};

export interface KeepAlive {
  root: HTMLElement;
  /** Read the article's parts from Bulletin and update the icon. */
  check(markdown: string): Promise<void>;
}

export function createKeepAlive(articleCid: string): KeepAlive {
  const link = grugLink(CONFIG.grugUrl, articleCid);

  const button = h('button', 'bar-button keep-button level-unknown');
  button.type = 'button';
  const iconSlot = h('span', 'bar-icon');
  iconSlot.innerHTML = ICON_CLOCK; // static markup only
  button.append(iconSlot);
  button.setAttribute('aria-expanded', 'false');

  const card = h('div', 'keep-card');
  card.hidden = true;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'How long this article is kept');
  card.addEventListener('click', (e) => e.stopPropagation());

  const root = h('span', 'keep', button, card);

  const setOpen = (open: boolean) => {
    card.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    root.classList.toggle('is-open', open);
  };
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(!!card.hidden);
  });
  document.addEventListener('click', () => {
    if (root.isConnected && !card.hidden) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (root.isConnected && e.key === 'Escape' && !card.hidden) {
      setOpen(false);
      button.focus();
    }
  });

  function show(v: View) {
    button.className = `bar-button keep-button level-${v.level}`;
    button.dataset.tip = v.tip;
    button.setAttribute('aria-label', v.tip);
    const parts: HTMLElement[] = [h('strong', 'keep-title', v.title), h('p', 'keep-body', v.body)];
    if (v.link && link) {
      const a = h('a', 'keep-link', 'Keep it alive', h('span', 'keep-arrow', '→'));
      a.href = link;
      a.addEventListener('click', async (e) => {
        e.preventDefault();
        setOpen(false);
        await (await getBackend()).openApp(link);
      });
      parts.push(a);
    }
    if (v.level !== 'unknown') parts.push(h('p', 'keep-note', 'Approximate: worked out from block numbers.'));
    card.replaceChildren(...parts);
  }

  show(UNKNOWN.checking);

  return {
    root,
    async check(markdown) {
      const hashes = articleHashes(articleCid, markdown);
      if (!hashes.length) return show(UNKNOWN.failed);
      const backend = await getBackend();
      const r = await backend.retention(hashes);
      if (!r.ok) {
        trace('retention', `can’t tell (${r.problem.kind})`, r.problem.detail);
        return show(r.problem.kind === 'unsupported' ? UNKNOWN['no-chain'] : r.problem.kind === 'unavailable' ? UNKNOWN.local : UNKNOWN.failed);
      }
      const a = articleRetention(r.value);
      trace('retention', `${a.level}: kept until ${a.keptUntil?.toISOString() ?? '–'}, ${a.missing}/${a.total} gone`);
      show(viewFor(a));
    },
  };
}
