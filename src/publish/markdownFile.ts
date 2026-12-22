// Reading a dropped Markdown file without changing a single byte of its text,
// plus a quick check of how the reader will display it.
import { renderArticle } from '../markdown.ts';

export const MAX_BYTES = 1_000_000;
const ACCEPTED = /\.(md|markdown|mdown|txt)$/i;

export class FileProblem extends Error {}

/** True for a file name the page reads as an article (anything else dropped is taken as an image). */
export const isMarkdownName = (name: string): boolean => ACCEPTED.test(name);

export interface MarkdownFileInfo {
  name: string;
  markdown: string;
  bytes: number;
  lineEndings: 'LF' | 'CRLF' | 'mixed' | 'none';
  finalNewline: boolean;
  bom: boolean;
}

/** Decode strictly as UTF-8, keeping a BOM and every line ending as they are. */
export function decodeMarkdownFile(name: string, data: Uint8Array): MarkdownFileInfo {
  if (!ACCEPTED.test(name)) {
    throw new FileProblem(`“${name}” doesn’t look like a Markdown file. Use a .md, .markdown or .txt file.`);
  }
  if (data.length === 0) throw new FileProblem(`“${name}” is empty.`);
  if (data.length > MAX_BYTES) {
    throw new FileProblem(`“${name}” is ${(data.length / 1e6).toFixed(1)} MB. The limit is ${MAX_BYTES / 1e6} MB.`);
  }
  let markdown: string;
  try {
    markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new FileProblem(`“${name}” isn’t valid UTF-8 text. Save it as UTF-8 and try again.`);
  }
  if (!markdown.trim()) throw new FileProblem(`“${name}” has no text in it.`);

  const crlf = (markdown.match(/\r\n/g) ?? []).length;
  const lf = (markdown.match(/\n/g) ?? []).length - crlf;
  const lineEndings = crlf && lf ? 'mixed' : crlf ? 'CRLF' : lf ? 'LF' : 'none';
  return {
    name,
    markdown,
    bytes: data.length,
    lineEndings,
    finalNewline: markdown.endsWith('\n'),
    bom: markdown.charCodeAt(0) === 0xfeff,
  };
}

export interface ArticleCheck {
  title: string | null;
  html: string;
  /** Things the author should know before signing; none of them block publishing. */
  notes: string[];
}

/** Render with the reader's own renderer and point out anything that will look different. */
export function checkArticle(markdown: string, articleId: string): ArticleCheck {
  const rendered = renderArticle(markdown, articleId);
  const count = (cls: string) => (rendered.html.match(new RegExp(`class="${cls}"`, 'g')) ?? []).length;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const notes: string[] = [];
  if (!rendered.title) notes.push('No “# Title” heading: the reader will show the author bar above the first paragraph.');
  const blocked = count('link-blocked');
  if (blocked) notes.push(`${plural(blocked, 'link uses', 'links use')} an address type the reader won’t open (only http, https, mailto and #headings).`);
  return { title: rendered.title, html: rendered.html, notes };
}

/** A file-name-friendly id from the title (or the file name). */
export function articleIdFor(title: string | null, fileName: string): string {
  const base = (title ?? fileName.replace(ACCEPTED, ''))
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'article';
}
