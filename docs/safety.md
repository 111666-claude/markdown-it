---
title: Safety
category: Main
---

# Safety

Many people don't understand that markdown format does not care much about
security. In many cases you have to pass output to sanitizers. `markdown-it`
provides 2 possible strategies to produce safe output:

1. Don't enable HTML. Extend markup features with [plugins](https://www.npmjs.org/browse/keyword/markdown-it-plugin). We think it's the best choice and use it by default.
   - That's ok for 99% of user needs.
   - Output will be safe without sanitizer.
2. Enable HTML and use external sanitizer package.

Also by default `markdown-it` prohibits some kind of links, which could be used
for XSS:

- `javascript:`, `vbscript:`
- `file:`
- `data:`, except some images (gif/png/jpeg/webp).

So, by default `markdown-it` should be safe. We care about it.

If you find a security problem, please
[report it privately](https://github.com/markdown-it/markdown-it/security/advisories/new).
Such reports are fixed with top priority.


## Resource limits

Parsing a document produces tokens before rendering starts, so a hostile
document must not be able to grow memory without bound.

Inline links and images are therefore limited to `maxInlineLinks` per document
(`4096` by default). Once a document has produced that many links, it is
parsed only up to that point: the rejected link and the rest of that document
are kept as plain text, never dropped. The counter is created for each
`parse` / `render` / `parseInline` / `renderInline` call and is not stored on
the parser, so the next document always starts from a clean state, and repeated
renders of the same source are identical.

Set `maxInlineLinks: Infinity` to disable the limit, or a smaller value to
tighten it:

```js
const md = new MarkdownIt({ maxInlineLinks: 1000 })
```

If your application streams many independent documents through one parser
instance, this limit applies to each document separately.



## Plugins

Usually, plugins operate with tokenized content, and that's enough to provide
safe output.

But there is one non-evident case you should know - don't allow plugins to
generate arbitrary element `id` and `name`. If those depend on user input -
always add prefixes to avoid DOM clobbering. See [discussion](https://github.com/markdown-it/markdown-it/issues/28) for details.

So, if you decide to use plugins that add extended class syntax or
autogenerating header anchors - be careful.
