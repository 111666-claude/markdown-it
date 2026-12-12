import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import markdownit from '../../src/index.ts'

// A parser instance is reused for unrelated documents. Inline tokenizing may
// look ahead (unclosed labels) and block rules may scan ahead (closures,
// terminators), so no token or scanning state may survive into a later parse.
// Every parse must start from a complete fresh state, must keep node boundaries
// equal to a dedicated parse of the same document, and a failure must not leave
// a partially updated stream behind for the next call.

function parseShape (tokens) {
  return tokens.map(token => ({
    type: token.type,
    tag: token.tag,
    nesting: token.nesting,
    level: token.level,
    content: token.content,
    markup: token.markup,
    info: token.info,
    attrs: token.attrs,
    meta: token.meta,
    map: token.map,
    hidden: token.hidden,
    block: token.block,
    children: token.children ? parseShape(token.children) : null
  }))
}

const samples = [
  'plain paragraph',
  '*em* and **strong**',
  '__em__ and ___strong em___',
  '~~strike~~ with *nested*',
  '[link](https://example.org "title")',
  '![image *alt*](https://example.org/a.png "title")',
  '[ref]: /url "title"\n\n[ref] and [text][ref]',
  '[ref]: /url\n\n[ref]',
  '*outer [inner](https://example.org) close*',
  '[outer *inner*](https://example.org)',
  '~~outer [inner](https://example.org) close~~',
  '*unclosed [label',
  '[unclosed *label',
  '![unclosed *label',
  '[label](<https://example.org>)',
  '`code` and ``code ` span``',
  '<!-- comment --> and <?pi?>',
  '<https://example.org> and <mail@example.org>',
  '> quote with *em*\n\n- list with **strong**',
  '| a | b |\n| - | - |\n| 1 | 2 |',
  '[a]: /u\n\n*a [b* c*',
  '*a [b*',
  'plain [text] without reference',
  'lone * star and _ underscore and ~ tilde ` tick',
  '\\* escaped \\* and \\` escaped'
]

describe('Parse isolation', function () {
  it('reusing an output token array does not merge node boundaries', function () {
    const md = markdownit()
    const tokens = []

    // A caller may keep one array and append several inline parses to it (for
    // example when a document is retried after a failed attempt). The second
    // parse must not absorb the trailing text of the first one, and each part
    // must keep the shape it has when parsed on its own.
    const first = md.parseInline('a *b* c', {})[0].children
    md.inline.parse('a *b* c', md, {}, tokens)
    assert.deepEqual(parseShape(tokens), parseShape(first))

    const boundary = tokens.length
    const second = md.parseInline('d [e](f) g', {})[0].children
    md.inline.parse('d [e](f) g', md, {}, tokens, boundary)

    assert.deepEqual(parseShape(tokens.slice(0, boundary)), parseShape(first))
    assert.deepEqual(parseShape(tokens.slice(boundary)), parseShape(second))
    assert.strictEqual(tokens[boundary - 1].type, 'text')
    assert.strictEqual(tokens[boundary - 1].content, ' c')
    assert.strictEqual(tokens[boundary].type, 'text')
    assert.strictEqual(tokens[boundary].content, 'd ')
  })

  it('re-parsing into the same array from the start replaces the old result', function () {
    const md = markdownit()
    const tokens = []

    md.inline.parse('a *b* c', md, {}, tokens)
    md.inline.parse('d [e](f) g', md, {}, tokens)

    assert.deepEqual(parseShape(tokens), parseShape(md.parseInline('d [e](f) g', {})[0].children))
  })

  it('re-parsing the children of a reused inline token replaces its result', function () {
    const md = markdownit()
    const tokens = md.parse('*a*', {})
    const children = tokens[1].children

    md.inline.parse('*b*', md, {}, children)

    assert.deepEqual(parseShape(children), parseShape(md.parseInline('*b*', {})[0].children))
    assert.deepEqual(children.map(token => token.content), ['', 'b', ''])
    assert.deepEqual(children.map(token => token.level), [0, 1, 0])
  })

  it('a failed inline parse publishes nothing into the caller array', function () {
    const md = markdownit()
    md.inline.ruler.before('text', 'explode', function (state) {
      if (state.src.includes('explode') && state.pos > 0) throw new Error('boom')
      return false
    })

    const children = md.parse('keep *me*', {})[1].children
    const before = parseShape(children)

    assert.throws(() => md.inline.parse('a *b* explode', md, {}, children), /boom/)
    assert.deepEqual(parseShape(children), before)

    // The next parse starts from a complete state and is unaffected.
    md.inline.parse('*fresh*', md, {}, children)
    assert.deepEqual(parseShape(children), parseShape(md.parseInline('*fresh*', {})[0].children))
  })

  it('a failed block parse publishes nothing and the next parse starts clean', function () {
    const md = markdownit()
    md.block.ruler.before('paragraph', 'explode', function (state, startLine, endLine) {
      const line = state.src.slice(state.bMarks[startLine], state.eMarks[startLine])
      if (!line.includes('explode')) return false
      state.push('partial', '', 0)
      throw new Error('boom')
    })

    const tokens = []
    assert.throws(() => md.block.parse('hello\n\nexplode', md, {}, tokens), /boom/)
    assert.deepEqual(tokens, [])

    md.block.parse('plain', md, {}, tokens)
    assert.deepEqual(tokens.map(token => token.type), ['paragraph_open', 'inline', 'paragraph_close'])
  })

  it('a reference definition in one document does not resolve in the next', function () {
    const md = markdownit()

    assert.strictEqual(md.render('[a]: old\n\n[a]'), '<p><a href="old">a</a></p>\n')
    assert.strictEqual(md.render('plain [a]'), '<p>plain [a]</p>\n')

    // Each render owns its env, so the definition above is gone.
    assert.strictEqual(md.render('plain [a]'), '<p>plain [a]</p>\n')
  })

  it('repeated parse of the same source yields the same tokens', function () {
    const md = markdownit({ html: true, typographer: true, linkify: true })

    for (const src of samples) {
      const first = md.parse(src, {})
      const second = md.parse(src, {})
      const third = md.parse(src, {})

      assert.deepEqual(parseShape(second), parseShape(first), src)
      assert.deepEqual(parseShape(third), parseShape(first), src)
    }
  })

  it('a parse after an unrelated document matches a dedicated parse', function () {
    const md = markdownit({ html: true, typographer: true, linkify: true })

    for (const before of samples) {
      for (const src of samples) {
        md.parse(before, {})
        const shared = parseShape(md.parse(src, {}))
        const dedicated = parseShape(markdownit({ html: true, typographer: true, linkify: true }).parse(src, {}))

        assert.deepEqual(shared, dedicated, `${JSON.stringify(before)} then ${JSON.stringify(src)}`)
      }
    }
  })

  it('a malformed document does not change what follows it', function () {
    const md = markdownit({ html: true, typographer: true, linkify: true })

    const malformed = samples.filter(src => /unclosed|lone|escaped/.test(src))
    assert.ok(malformed.length > 0)

    for (const bad of malformed) {
      for (const src of samples) {
        md.parse(bad, {})
        const shared = parseShape(md.parse(src, {}))
        const dedicated = parseShape(markdownit({ html: true, typographer: true, linkify: true }).parse(src, {}))

        assert.deepEqual(shared, dedicated, `${JSON.stringify(bad)} then ${JSON.stringify(src)}`)
      }
    }
  })

  it('empty input and ordinary paragraphs stay stable between documents', function () {
    const md = markdownit({ html: true, typographer: true, linkify: true })
    const expectedEmpty = parseShape(markdownit({ html: true, typographer: true, linkify: true }).parse('', {}))
    const expectedPlain = parseShape(markdownit({ html: true, typographer: true, linkify: true }).parse('plain paragraph', {}))

    for (const src of samples) {
      md.parse(src, {})
      assert.deepEqual(parseShape(md.parse('', {})), expectedEmpty)
      assert.deepEqual(parseShape(md.parse('plain paragraph', {})), expectedPlain)
    }
  })

  it('keeps node boundaries when emphasis and a link lookahead interleave', function () {
    const md = markdownit()

    const expectBoundaries = (src, types) => {
      const tokens = md.parse(src, {})
      assert.strictEqual(tokens.length, 3, src)
      assert.deepEqual(tokens[1].children.map(token => token.type), types, src)
      assert.deepEqual(md.parse(src, {})[1].children.map(token => token.type), types, src)
    }

    expectBoundaries('[a *b* c](d)', ['link_open', 'text', 'em_open', 'text', 'em_close', 'text', 'link_close'])
    expectBoundaries('*a [b](c) d*', ['em_open', 'text', 'link_open', 'text', 'link_close', 'text', 'em_close'])
    // The label is unclosed, so its lookahead must not publish a link.
    expectBoundaries('*a [b*', ['em_open', 'text', 'em_close'])
  })
})
