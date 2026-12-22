import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowedHref, renderArticle, slugify } from '../src/markdown.ts';

const r = (md: string) => renderArticle(md, 'first-article').html;

describe('rendering', () => {
  it('escapes raw HTML instead of executing it', () => {
    const html = r('Hi <script>alert(1)</script> <b>x</b>\n\n<div onclick="x()">block</div>\n');
    expect(html).not.toMatch(/<script|<b>|<div onclick/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;div onclick=&quot;x()&quot;&gt;block&lt;/div&gt;');
  });

  it('renders images as an empty slot: the address only as data, never an <img>', () => {
    const html = r('![A *satellite* dish](https://example.com/a.jpg)\n\n![x](" onerror="alert(1))\n');
    expect(html).not.toMatch(/<img|\ssrc=/);
    expect(html).toContain('class="img-slot" data-src="https://example.com/a.jpg"');
    expect(html).toContain('A satellite dish');
    expect(html).not.toContain('" onerror');
  });

  it('blocks disallowed link schemes', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,hi', 'vbscript:x', 'file:///etc/passwd', '/relative', 'ftp://x']) {
      expect(isAllowedHref(href)).toBe(false);
      const html = r(`[click](${href})\n`);
      expect(html).not.toMatch(/<a /);
      expect(html).toContain('link-blocked');
    }
  });

  it('allows http(s), mailto and in-article anchors', () => {
    expect(r('[a](https://example.com)\n')).toMatch(/<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer nofollow">/);
    expect(r('<mailto:a@example.com>\n')).toContain('href="mailto:a@example.com"');
  });

  it('rewrites in-article anchors to keep the article route', () => {
    const html = r('# Top\n\n## Why sign\n\n[go](#why-sign)\n');
    expect(html).toContain('<h2 id="h-why-sign" tabindex="-1">');
    expect(html).toContain('href="#first-article/why-sign"');
  });

  it('autolinks bare URLs and www. domains', () => {
    const html = r('see https://example.com/x and www.example.org\n');
    expect(html).toContain('href="https://example.com/x"');
    expect(html).toContain('href="http://www.example.org"');
  });

  it('supports tables (wrapped for overflow), strikethrough and task lists', () => {
    const html = r('| a | b |\n|---|---|\n| 1 | 2 |\n\n~~gone~~\n\n- [x] done\n- [ ] todo\n');
    expect(html).toMatch(/<div class="scroll-x table-wrap"[^>]*><table>/);
    expect(html).toContain('<s>gone</s>');
    expect(html).toContain('<ul class="task-list">');
    expect(html).toMatch(/<input type="checkbox" class="task-checkbox" disabled checked[^>]*> done/);
    expect(html).toMatch(/<input type="checkbox" class="task-checkbox" disabled aria-label="Not done"> todo/);
  });

  it('dedupes heading slugs and keeps Unicode', () => {
    expect(slugify('Café — 日本語!')).toBe('café-日本語');
    const { headingSlugs } = renderArticle('## A\n\n## A\n', 'x');
    expect(headingSlugs).toEqual(['a', 'a-1']);
  });
});

describe('sample article', () => {
  const md = readFileSync(join(__dirname, '../content/first-article.md'), 'utf8');
  const out = renderArticle(md, 'first-article');

  it('has a title and every table-of-contents link resolves to a heading', () => {
    expect(out.title).toBe('Notes From a Slow Network');
    const targets = [...out.html.matchAll(/data-anchor="([^"]+)"/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThanOrEqual(6);
    for (const t of targets) expect(out.headingSlugs).toContain(t);
  });

  it('contains no executable or fetching markup', () => {
    expect(out.html).not.toMatch(/<(script|img|iframe|object|embed|style)\b/i);
    expect(out.html).not.toMatch(/href="(javascript|data):/i);
  });
});

describe('autolink scope', () => {
  it('does not link bare domains (GFM behaviour)', () => {
    expect(r('visit example.com today\n')).not.toMatch(/<a /);
  });
  it('blocked autolinks keep only their label', () => {
    const html = r('<javascript:alert(1)>\n');
    expect(html).not.toMatch(/<a /);
    expect(html).toContain('link-blocked');
  });
});

describe('formatDate', async () => {
  const { formatDate } = await import('../src/byline.ts');
  it('formats ISO dates like Medium, without timezone drift', () => {
    expect(formatDate('2025-12-30')).toBe('Dec 30, 2025');
    expect(formatDate('2025-01-01')).toBe('Jan 1, 2025');
  });
  it('returns null for missing or malformed dates', () => {
    expect(formatDate(null)).toBeNull();
    expect(formatDate('30/12/2025')).toBeNull();
    expect(formatDate('2025-13-45')).toBeNull();
  });
});
