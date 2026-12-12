import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import markdownit from '../../src/index.ts'

// Reference definitions resolved by the block phase are stored in `env`, which
// belongs to the caller and may be handed to several documents in a row. Every
// document must own exactly one table: labels from an earlier document are not
// visible to a later one, a failed parse publishes nothing, and a retry or an
// equivalent parse on a fresh instance produces the same result.

function referenceKeys (env) {
  return env.references ? Object.keys(env.references).sort() : []
}

describe('Reference lifecycle', function () {
  it('does not resolve labels defined by an earlier document', function () {
    const md = markdownit()
    const env = {}

    assert.strictEqual(md.render('[a]: one\n\n[a]', env), '<p><a href="one">a</a></p>\n')
    assert.deepEqual(referenceKeys(env), ['A'])

    assert.strictEqual(md.render('[a] and [b][a]', env), '<p>[a] and [b][a]</p>\n')
    assert.deepEqual(referenceKeys(env), [])
  })

  it('replaces the table instead of merging documents', function () {
    const md = markdownit()
    const env = {}

    md.render('[a]: one', env)
    assert.deepEqual(referenceKeys(env), ['A'])

    md.render('[b]: two', env)
    assert.deepEqual(referenceKeys(env), ['B'])
    assert.strictEqual(env.references.A, undefined)
    assert.strictEqual(env.references.B.href, 'two')
  })

  it('keeps definitions local when they appear between paragraphs and list items', function () {
    const md = markdownit()
    const env = {}

    const first = [
      'intro [one]',
      '',
      '[one]: /one',
      '',
      '- item [two]',
      '- [two]: /two',
      '',
      '> quote [three]',
      '>',
      '> [three]: /three'
    ].join('\n')

    const expected = '<p>intro <a href="/one">one</a></p>\n' +
      '<ul>\n<li>item <a href="/two">two</a></li>\n<li></li>\n</ul>\n' +
      '<blockquote>\n<p>quote <a href="/three">three</a></p>\n</blockquote>\n'

    assert.strictEqual(md.render(first, env), expected)
    assert.deepEqual(referenceKeys(env), ['ONE', 'THREE', 'TWO'])

    // None of the three labels exists in the next document.
    assert.strictEqual(
      md.render('[one] [two] [three]', env),
      '<p>[one] [two] [three]</p>\n'
    )
    assert.deepEqual(referenceKeys(env), [])
  })

  it('publishes nothing when parsing fails', function () {
    const md = markdownit()

    md.core.ruler.after('inline', 'explode', function (state) {
      if (state.src.includes('explode')) throw new Error('boom')
    })

    const env = {}
    assert.throws(() => md.parse('[a]: one\n\n[a] explode', env), /boom/)
    assert.strictEqual(env.references, undefined)

    // A retry starts from a complete state.
    md.core.ruler.disable('explode')

    const expectedEnv = {}
    const expected = md.render('[a]: one\n\n[a]', expectedEnv)
    assert.strictEqual(md.render('[a]: one\n\n[a]', env), expected)
    assert.deepEqual(env.references, expectedEnv.references)
  })

  it('a failed document does not affect what follows it', function () {
    const md = markdownit()

    md.core.ruler.after('inline', 'explode', function (state) {
      if (state.src.includes('explode')) throw new Error('boom')
    })

    // Both documents are parsed with the same (reused) environment, so the
    // second one has to resolve `[keep]` from its own definitions, not from the
    // failed attempt in between.
    const env = {}
    assert.strictEqual(md.render('[keep]: /keep\n\n[keep]', env), '<p><a href="/keep">keep</a></p>\n')

    const freshEnv = {}
    assert.throws(() => md.parse('[a]: one\n\n[a] explode', freshEnv), /boom/)
    assert.strictEqual(freshEnv.references, undefined)

    assert.strictEqual(md.render('[keep]: /keep\n\n[keep]', env), '<p><a href="/keep">keep</a></p>\n')
    assert.deepEqual(referenceKeys(env), ['KEEP'])

    md.core.ruler.disable('explode')
    assert.strictEqual(markdownit().render('[a]: one\n\n[a]'), '<p><a href="one">a</a></p>\n')
  })

  it('rolls back a failed parse over an earlier table', function () {
    const md = markdownit()

    md.core.ruler.after('inline', 'explode', function (state) {
      if (state.src.includes('explode')) throw new Error('boom')
    })

    const env = { references: { INJECTED: { href: '/injected', title: '' } } }
    assert.throws(() => md.parse('[a]: one\n\n[a] explode', env), /boom/)

    // The pre-existing value is the caller's state, not this document's.
    assert.deepEqual(env.references, { INJECTED: { href: '/injected', title: '' } })

    // It is not used to resolve labels in the retry either.
    md.core.ruler.disable('explode')
    assert.strictEqual(md.render('[injected]', env), '<p>[injected]</p>\n')
  })

  it('is stable when the same source and environment are rendered again', function () {
    const md = markdownit({ html: true, typographer: true, linkify: true })
    const env = {}
    const src = '[a]: /a "A"\n\n# [a]\n\n- [a]\n\n[a]: /ignored'

    const first = md.render(src, env)
    const firstRefs = structuredClone(env.references)

    for (let i = 0; i < 5; i++) {
      assert.strictEqual(md.render(src, env), first)
      assert.deepEqual(env.references, firstRefs)
    }
  })

  it('matches a fresh instance after an unrelated document', function () {
    const samples = [
      'plain paragraph',
      '[a]: /a\n\n[a]',
      '[a]: /a "A"\n\n[a] [text][a] [a][]',
      'before [x]\n\n[x]: /x',
      '- item [y]\n\n  [y]: /y',
      '> quote [z]\n> [z]: /z',
      'no references here',
      '[missing]'
    ]

    const sources = [
      '[a]: old\n\n[a]',
      '[b]: old\n\n- [b]\n\n[b]',
      '> [c]: old\n\n[c]',
      '[d]: old\n\n*failure*'
    ]

    for (const before of sources) {
      for (const src of samples) {
        const shared = markdownit()
        const env = {}
        shared.render(before, env)

        const actual = shared.render(src, env)
        const expected = markdownit().render(src)

        assert.strictEqual(actual, expected, JSON.stringify({ before, src }))
      }
    }
  })

  it('keeps first definition wins within one document', function () {
    const md = markdownit()
    const env = {}

    assert.strictEqual(
      md.render('[a]: /first\n\n[a]: /second\n\n[a]', env),
      '<p><a href="/first">a</a></p>\n'
    )
    assert.strictEqual(env.references.A.href, '/first')
  })

  it('does not resolve a previous document in inline-only parsing', function () {
    const md = markdownit()
    const env = {}

    assert.strictEqual(md.render('[a]: /a\n\n[a]', env), '<p><a href="/a">a</a></p>\n')
    assert.strictEqual(md.renderInline('[a]', env), '[a]')
    assert.deepEqual(referenceKeys(env), [])
  })

  it('a nested render with the same environment does not disturb the outer document', function () {
    const md = markdownit()
    const env = {}

    let nested
    let inNestedRender = false
    const defaultRender = md.renderer.rules.paragraph_open
    md.renderer.rules.paragraph_open = function (tokens, idx, options, env, self) {
      if (!inNestedRender) {
        inNestedRender = true
        nested = md.render('[inner]: /inner\n\n[inner]', env)
      }
      if (defaultRender) return defaultRender(tokens, idx, options, env, self)
      return self.renderToken(tokens, idx, options)
    }

    assert.strictEqual(md.render('[outer]: /outer\n\n[outer]', env), '<p><a href="/outer">outer</a></p>\n')
    assert.strictEqual(nested, '<p><a href="/inner">inner</a></p>\n')

    // The outer document's table survived the nested one and is what remains.
    assert.deepEqual(referenceKeys(env), ['OUTER'])

    md.renderer.rules.paragraph_open = defaultRender
    assert.strictEqual(md.render('[inner]', env), '<p>[inner]</p>\n')
  })

  it('a nested parse from a core rule keeps the outer definitions', function () {
    const md = markdownit()
    const env = {}

    let nested = false
    md.core.ruler.after('inline', 'nested_parse', function (state) {
      if (nested) return
      nested = true
      md.parse('[inner]: /inner\n\n[inner]', env)
    })

    // `[outer]` is resolved after the nested parse, so it has to still see the
    // outer table. The nested document's label must not leak either way.
    assert.strictEqual(md.render('[outer]: /outer\n\n[outer]', env), '<p><a href="/outer">outer</a></p>\n')
    assert.deepEqual(referenceKeys(env), ['OUTER'])
    assert.strictEqual(env.references.INNER, undefined)

    md.core.ruler.disable('nested_parse')
  })

  it('leaves ordinary self-contained documents unchanged', function () {
    const cases = [
      '[a]: /a\n\n[a]',
      '[a]: /a "title"\n\n[a]',
      'text\n\n[a]: /a\n\n[a] and [b][a] and [a][]',
      '![alt][img]\n\n[img]: /img.png "t"',
      '[a]: /a\n\n[a] [missing]',
      'plain text with [brackets] and [link](/url)'
    ]

    for (const src of cases) {
      const md = markdownit()
      const env = {}
      const expectedEnv = {}

      assert.strictEqual(md.render(src, env), markdownit().render(src), src)
      markdownit().parse(src, expectedEnv)
      assert.deepEqual(env.references, expectedEnv.references, src)
    }
  })
})
