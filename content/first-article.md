# Notes From a Slow Network

> **Sample article.** No first article was supplied for this milestone, so this
> placeholder text was written to exercise the reader. Replace
> `content/first-article.md` and run `npm run sign` to use real content.

*By the Publish test desk · 8 December 2026*

## Contents

1. [Why sign an article](#why-sign-an-article)
2. [What the reader checks](#what-the-reader-checks)
3. [Formatting that has to survive](#formatting-that-has-to-survive)
4. [Things the reader refuses to do](#things-the-reader-refuses-to-do)
5. [Open questions](#open-questions)

## Why sign an article

A published piece travels through caches, mirrors and gateways before anyone
reads it. Each hop is a chance for the text to change. A signature lets the
reader answer one narrow question — *did this exact text come from the holder of
this key?* — without trusting any of the hops in between.

It does **not** say whether the author is who they claim to be, whether the
article is true, or whether it is the latest version. Those are separate
problems, and ~~a signature solves all of them~~ a signature solves none of them.

## What the reader checks

The envelope carries five fields. The reader rebuilds the signed message from
three of them and verifies it with sr25519:

```text
message = UTF8("publish.dot/article/v1/sr25519\0") || publicKey[32] || UTF8(markdown)
```

Every byte of the Markdown counts: Unicode such as “curly quotes”, naïve café
spellings, 日本語, and emoji 🛰️ all go into the hash exactly as written, and so
does the newline at the very end of this file.

### Field reference

| Field | Type | Example | Notes |
|-------|------|---------|-------|
| `version` | number | `1` | Anything else is rejected before verification is attempted. |
| `algorithm` | string | `"sr25519"` | Only sr25519 is supported in V1. |
| `publicKey` | hex string | `0x` + 64 hex characters | The 32 raw key bytes are also part of the signed message, binding the key to the text. |
| `markdown` | string | the article | Rendered only after the signature checks out. |
| `signature` | hex string | `0x` + 128 hex characters | 64-byte Schnorrkel signature over the message above. |

### A wide line of code

Long lines should scroll inside their own box instead of pushing the page sideways:

```ts
export async function loadArticle(id: string): Promise<LoadResult> { const url = FIXTURES[id]; if (!url) return { ok: false, error: { kind: 'unknown-article', id } }; /* …and so on, deliberately long… */ }
```

## Formatting that has to survive

Checklist for this milestone:

- [x] CommonMark paragraphs, emphasis and `inline code`
- [x] Tables, task lists, ~~strikethrough~~ and autolinks
- [ ] CID lookup through Bulletin
- [ ] Product host integration

Bare links become clickable: https://example.com/articles/slow-network and
<mailto:desk@example.com> both work, as does www.example.org.

A nested list, for good measure:

1. First level
   - Second level with a [link back to the top](#notes-from-a-slow-network)
   - Another item
2. Back to the first level

---

## Things the reader refuses to do

Raw HTML is shown as text, not executed: <script>alert("hi")</script> and
<b>bold tags</b> should appear literally.

Images are never fetched. This one should appear only as its alt text:

![A grainy photo of a satellite dish at dusk](https://example.com/dish.jpg)

Links with unexpected schemes are not made clickable:
[this javascript link](javascript:alert(1)) and [this data link](data:text/html,hi)
should stay inert.

## Open questions

- Should the reader show *when* an article was signed? V1 has no timestamp field.
- How should a reader present an article whose key it has never seen before?

That's the end of the sample. Thanks for reading.
