// The "Publish with another key" panel above the bottom bar. The page is rebuilt on every change,
// so each step is one element that is built once and put back: typed text stays in its field.
import { shortKey } from '../identity.ts';
import type { AuthorPreview, ExternalAccount } from './external.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function textField(id: string, label: string, placeholder: string): HTMLInputElement {
  const input = el('input', 'external-input');
  input.id = id;
  input.type = 'text';
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('aria-label', label);
  return input;
}

function problemLine(input: HTMLInputElement): (message: string) => void {
  const line = el('p', 'problem external-problem');
  line.id = `${input.id}-problem`;
  line.setAttribute('role', 'alert');
  input.setAttribute('aria-describedby', line.id);
  input.after(line);
  return (message) => {
    line.textContent = message;
    input.setAttribute('aria-invalid', String(message !== ''));
  };
}

function onEnter(input: HTMLInputElement, run: () => void): void {
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    run();
  });
}

function section(title: string, ...children: (Node | string)[]): HTMLElement {
  const heading = el('h2', 'external-title', title);
  const node = el('section', 'external-panel', heading, ...children);
  node.setAttribute('aria-label', title);
  return node;
}

function authorText(preview: AuthorPreview | null, publicKey: string): (Node | string)[] {
  if (!preview) return [];
  if (preview.s === 'loading') return ['Looking up the name…'];
  if (preview.s === 'failed') return ['Couldn’t look up this account’s name. You can still publish: readers see the name if their own lookup works.'];
  const { author } = preview;
  if (author.source === 'key') {
    return ['No name found for this account. Readers will see ', el('b', '', shortKey(publicKey)), '. If you own a dotNS name, set it as the account’s primary name.'];
  }
  return ['Readers will see ', el('b', '', author.name), '.'];
}

// ---------- step 1: which account ----------

export interface AccountStep {
  el: HTMLElement;
  showProblem(message: string): void;
  showAuthor(preview: AuthorPreview | null, publicKey: string): void;
}

export const ACCOUNT_INPUT = 'external-address';

export function accountStep(on: { change(text: string): void; submit(text: string): void; cancel(): void }): AccountStep {
  const input = textField(ACCOUNT_INPUT, 'Account address', 'Account address');
  const author = el('p', 'external-note');
  author.setAttribute('aria-live', 'polite');
  const submit = () => on.submit(input.value);
  const node = section(
    'Publish with another key',
    el('p', 'external-note', 'Sign in another wallet, such as polkadot.js or Polkadot Vault, and paste the signature here. Start with the address of the account you’ll sign with.'),
    input,
    author,
    el('div', 'external-actions', button('Continue', 'primary', submit), button('Cancel', 'text-action', on.cancel)),
  );
  const showProblem = problemLine(input);
  input.addEventListener('input', () => {
    showProblem('');
    on.change(input.value);
  });
  onEnter(input, submit);
  return { el: node, showProblem, showAuthor: (preview, publicKey) => author.replaceChildren(...authorText(preview, publicKey)) };
}

// ---------- step 2: copy, sign, paste ----------

export interface SignatureStep {
  el: HTMLElement;
  showProblem(message: string): void;
  showAuthor(preview: AuthorPreview | null): void;
}

export const COPY_MESSAGE = 'external-copy';

export function signatureStep(
  account: ExternalAccount,
  message: string,
  /** The browser kept the article, so the author may close this page meanwhile. */
  kept: boolean,
  on: { submit(text: string): void; cancel(): void },
): SignatureStep {
  const messageField = textField('external-message', 'Message to sign', '');
  messageField.readOnly = true;
  messageField.value = message;
  messageField.addEventListener('focus', () => messageField.select());
  const copy = button('Copy message', 'primary', async () => {
    try {
      await navigator.clipboard.writeText(message);
      copy.textContent = 'Copied ✓';
    } catch {
      messageField.focus(); // selected, so the author can copy it by hand
      copy.textContent = `Press ${/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘C' : 'Ctrl+C'} to copy`;
    }
    setTimeout(() => (copy.textContent = 'Copy message'), 1800);
  });
  copy.id = COPY_MESSAGE;

  const input = textField('external-signature', 'Signature', '0x…');
  const submit = () => on.submit(input.value);
  const author = el('p', 'external-note');
  author.setAttribute('aria-live', 'polite');

  const vault = el(
    'details',
    'external-help',
    el('summary', '', 'Signing with Polkadot Vault'),
    el(
      'ul',
      '',
      el('li', '', 'Add the Vault account to the polkadot.js browser extension. Accounts added directly to polkadot.js Apps can’t sign messages.'),
      el('li', '', 'In the extension, set the account to one network, not “any network”.'),
      el('li', '', 'When you sign, the extension shows a QR code. Scan it with Vault, approve, then scan Vault’s code with the extension.'),
      el('li', '', 'Vault shows the message as a long code, not as your article. That’s expected.'),
    ),
  );

  const node = section(
    'Sign your article',
    author,
    el(
      'ol',
      'external-steps',
      el('li', '', 'Copy this message.', el('div', 'external-row', messageField, copy)),
      el(
        'li',
        '',
        'Open ',
        el('b', '', 'polkadot.js.org/apps'),
        ', on this or another computer, and go to ',
        el('b', '', 'Developer → Sign and verify'),
        '. Choose the account ',
        el('code', '', account.address),
        ', paste the message and sign it.',
        vault,
      ),
      el('li', '', 'Paste the signature here.', input),
    ),
    el('div', 'external-actions', button('Publish', 'primary', submit), button('Cancel', 'text-action', on.cancel)),
    el(
      'p',
      'external-note',
      kept
        ? 'You can close this page while you sign. Your article will be here when you come back in this browser.'
        : 'Keep this page open while you sign: this browser can’t save your article.',
    ),
  );
  const showProblem = problemLine(input);
  input.addEventListener('input', () => showProblem(''));
  onEnter(input, submit);
  return { el: node, showProblem, showAuthor: (preview) => author.replaceChildren(...authorText(preview, account.publicKey)) };
}
