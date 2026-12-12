import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import markdownit from '../../src/index.ts'
import forInline from 'markdown-it-for-inline'

describe('API', function () {
  it('constructor', function () {
    assert.throws(function () {
      markdownit('bad preset')
    })

    // options should override preset
    const md = markdownit('commonmark', { html: false })
    assert.strictEqual(md.render('<!-- -->'), '<p>&lt;!-- --&gt;</p>\n')
  })

  it('configure coverage', function () {
    const md = markdownit()

    // conditions coverage
    md.configure({})
    assert.strictEqual(md.render('123'), '<p>123</p>\n')

    assert.throws(function () {
      md.configure()
    })
  })

  it('plugin', function () {
    let succeeded = false

    function plugin (slf, opts) { if (opts === 'bar') { succeeded = true } }

    const md = markdownit()

    md.use(plugin, 'foo')
    assert.strictEqual(succeeded, false)
    md.use(plugin, 'bar')
    assert.strictEqual(succeeded, true)
  })

  it('highlight', function () {
    const md = markdownit({
      highlight: function (str) {
        return `<pre><code>==${str}==</code></pre>`
      }
    })

    assert.strictEqual(md.render('```\nhl\n```'), '<pre><code>==hl\n==</code></pre>\n')
  })

  it('highlight escape by default', function () {
    const md = markdownit({
      highlight: function () {
        return ''
      }
    })

    assert.strictEqual(md.render('```\n&\n```'), '<pre><code>&amp;\n</code></pre>\n')
  })

  it('highlight arguments', function () {
    const md = markdownit({
      highlight: function (str, lang, attrs) {
        assert.strictEqual(lang, 'a')
        assert.strictEqual(attrs, 'b  c  d')
        return `<pre><code>==${str}==</code></pre>`
      }
    })

    assert.strictEqual(md.render('``` a  b  c  d \nhl\n```'), '<pre><code>==hl\n==</code></pre>\n')
  })

  it('force hardbreaks', function () {
    const md = markdownit({ breaks: true })

    assert.strictEqual(md.render('a\nb'), '<p>a<br>\nb</p>\n')
    md.set({ xhtmlOut: true })
    assert.strictEqual(md.render('a\nb'), '<p>a<br />\nb</p>\n')
  })

  it('xhtmlOut enabled', function () {
    const md = markdownit({ xhtmlOut: true })

    assert.strictEqual(md.render('---'), '<hr />\n')
    assert.strictEqual(md.render('![]()'), '<p><img src="" alt="" /></p>\n')
    assert.strictEqual(md.render('a  \\\nb'), '<p>a  <br />\nb</p>\n')
  })

  it('xhtmlOut disabled', function () {
    const md = markdownit()

    assert.strictEqual(md.render('---'), '<hr>\n')
    assert.strictEqual(md.render('![]()'), '<p><img src="" alt=""></p>\n')
    assert.strictEqual(md.render('a  \\\nb'), '<p>a  <br>\nb</p>\n')
  })

  it('bulk enable/disable rules in different chains', function () {
    const md = markdownit()

    const was = {
      core: md.core.ruler.getRules('').length,
      block: md.block.ruler.getRules('').length,
      inline: md.inline.ruler.getRules('').length
    }

    // Disable 2 rule in each chain & compare result
    md.disable(['block', 'inline', 'code', 'fence', 'emphasis', 'entity'])

    const now = {
      core: md.core.ruler.getRules('').length + 2,
      block: md.block.ruler.getRules('').length + 2,
      inline: md.inline.ruler.getRules('').length + 2
    }

    assert.deepEqual(was, now)

    // Enable the same rules back
    md.enable(['block', 'inline', 'code', 'fence', 'emphasis', 'entity'])

    const back = {
      core: md.core.ruler.getRules('').length,
      block: md.block.ruler.getRules('').length,
      inline: md.inline.ruler.getRules('').length
    }

    assert.deepEqual(was, back)
  })

  it('bulk enable/disable with errors control', function () {
    const md = markdownit()

    assert.throws(function () {
      md.enable(['link', 'code', 'invalid'])
    })
    assert.throws(function () {
      md.disable(['link', 'code', 'invalid'])
    })
    assert.doesNotThrow(function () {
      md.enable(['link', 'code'])
    })
    assert.doesNotThrow(function () {
      md.disable(['link', 'code'])
    })
  })

  it('bulk enable/disable should understand strings', function () {
    const md = markdownit()

    md.disable('emphasis')
    assert(md.renderInline('_foo_'), '_foo_')

    md.enable('emphasis')
    assert(md.renderInline('_foo_'), '<em>foo</em>')
  })

  it('input type check', function () {
    const md = markdownit()

    assert.throws(
      function () { md.render(null) },
      /Input data should be a String/
    )
  })
})

describe('Plugins', function () {
  it('should not loop infinitely if all rules are disabled', function () {
    const md = markdownit()

    md.inline.ruler.enableOnly([])
    md.inline.ruler2.enableOnly([])
    md.block.ruler.enableOnly([])

    assert.throws(() => md.render(' - *foo*\n - `bar`'), /none of the block rules matched/)
  })

  it('should not loop infinitely if inline rule doesn\'t increment pos', function () {
    const md = markdownit()

    md.inline.ruler.after('text', 'custom', function (state/*, silent */) {
      if (state.src.charCodeAt(state.pos) !== 0x40/* @ */) return false
      return true
    })

    assert.throws(() => md.render('foo@bar'), /inline rule didn't increment state.pos/)
    assert.throws(() => md.render('[foo@bar]()'), /inline rule didn't increment state.pos/)
  })

  it('should not loop infinitely if block rule doesn\'t increment pos', function () {
    const md = markdownit()

    md.block.ruler.before('paragraph', 'custom', function (state, startLine/*, endLine, silent */) {
      const pos = state.bMarks[startLine] + state.tShift[startLine]
      if (state.src.charCodeAt(pos) !== 0x40/* @ */) return false
      return true
    }, { alt: ['paragraph'] })

    assert.throws(() => md.render('foo\n@bar\nbaz'), /block rule didn't increment state.line/)
    assert.throws(() => md.render('foo\n\n@bar\n\nbaz'), /block rule didn't increment state.line/)
  })
})

describe('Misc', function () {
  it('Should store reference labels in token metadata', function () {
    const md = markdownit()
    const tokens = md.parse('[text][foo bar]\n\n![alt][FOO   BAR]\n\n[Foo Bar]: /url', {})
    const inlineTokens = tokens.filter(token => token.type === 'inline')
    const expectedMeta = Object.create(null)
    expectedMeta.label = 'FOO BAR'

    assert.deepEqual(inlineTokens[0].children[0].meta, expectedMeta)
    assert.deepEqual(inlineTokens[1].children[0].meta, expectedMeta)
  })

  it('Should strip reference definition tokens by default', function () {
    const md = markdownit()
    const src = '[foo]: /url\n\ntext'

    assert.deepEqual(md.parse(src, {}).filter(t => t.type === 'reference_definition'), [])

    md.core.ruler.disable('strip_references')
    const tokens = md.parse(src, {}).filter(t => t.type === 'reference_definition')
    const expectedMeta = Object.create(null)
    expectedMeta.label = 'FOO'

    assert.strictEqual(tokens.length, 1)
    assert.deepEqual(tokens[0].map, [0, 1])
    assert.deepEqual(tokens[0].meta, expectedMeta)
  })

  it('Should not affect line breaks with reference definition tokens', function () {
    const md = markdownit()
    md.core.ruler.disable('strip_references')

    assert.strictEqual(md.render('- [foo]: /url'), '<ul>\n<li></li>\n</ul>\n')
    assert.strictEqual(md.render('> [foo]: /url'), '<blockquote></blockquote>\n')
    assert.strictEqual(md.render('> [foo]: /url\n> bar'), '<blockquote>\n<p>bar</p>\n</blockquote>\n')
    assert.strictEqual(md.render('- [foo]: /url\n\n  > bar'),
      '<ul>\n<li>\n<blockquote>\n<p>bar</p>\n</blockquote>\n</li>\n</ul>\n')
  })

  it('Should limit reference label to 999 characters', function () {
    const md = markdownit()
    const env = {}

    md.parse(`[${'a'.repeat(999)}]: /url\n\n[${'b'.repeat(1000)}]: /url`, env)
    assert.deepEqual(Object.keys(env.references), ['A'.repeat(999)])
  })

  it('Should require whitespace before reference title continued on next line', function () {
    const md = markdownit()

    assert.strictEqual(md.render('- [ref]: <url>"open\n  close"'),
      '<ul>\n<li>[ref]: &lt;url&gt;&quot;open\nclose&quot;</li>\n</ul>\n')
    assert.strictEqual(md.render('[ref]: <url> "open\nclose"\n\n[ref]'),
      '<p><a href="url" title="open\nclose">ref</a></p>\n')
  })

  it('Should replace NULL characters', function () {
    const md = markdownit()

    assert.strictEqual(md.render('foo\u0000bar'), '<p>foo\uFFFDbar</p>\n')
  })

  it('Should correctly parse strings without tailing \\n', function () {
    const md = markdownit()

    assert.strictEqual(md.render('123'), '<p>123</p>\n')
    assert.strictEqual(md.render('123\n'), '<p>123</p>\n')

    assert.strictEqual(md.render('    codeblock'), '<pre><code>codeblock\n</code></pre>\n')
    assert.strictEqual(md.render('    codeblock\n'), '<pre><code>codeblock\n</code></pre>\n')
  })

  it('Should quickly exit on empty string', function () {
    const md = markdownit()

    assert.strictEqual(md.render(''), '')
  })

  it('Should parse inlines only', function () {
    const md = markdownit()

    assert.strictEqual(md.renderInline('a *b* c'), 'a <em>b</em> c')
  })

  it('Renderer should have pluggable inline and block rules', function () {
    const md = markdownit()

    md.renderer.rules.em_open = function () { return '<it>' }
    md.renderer.rules.em_close = function () { return '</it>' }
    md.renderer.rules.paragraph_open = function () { return '<par>' }
    md.renderer.rules.paragraph_close = function () { return '</par>' }

    assert.strictEqual(md.render('*b*'), '<par><it>b</it></par>')
  })

  it('Zero preset should disable everything', function () {
    const md = markdownit('zero')

    assert.strictEqual(md.render('___foo___'), '<p>___foo___</p>\n')
    assert.strictEqual(md.renderInline('___foo___'), '___foo___')

    md.enable('emphasis')

    assert.strictEqual(md.render('___foo___'), '<p><em><strong>foo</strong></em></p>\n')
    assert.strictEqual(md.renderInline('___foo___'), '<em><strong>foo</strong></em>')
  })

  it('Should correctly check block termination rules when those are disabled (#13)', function () {
    const md = markdownit('zero')

    assert.strictEqual(md.render('foo\nbar'), '<p>foo\nbar</p>\n')
  })

  it('Should render link target attr', function () {
    const md = markdownit()
      .use(forInline, 'target', 'link_open', function (tokens, idx) {
        tokens[idx].attrs.push(['target', '_blank'])
      })

    assert.strictEqual(md.render('[foo](bar)'), '<p><a href="bar" target="_blank">foo</a></p>\n')
  })

  it('Should normalize CR to LF', function () {
    const md = markdownit()

    assert.strictEqual(
      md.render('# test\r\r - hello\r - world\r'),
      md.render('# test\n\n - hello\n - world\n')
    )
  })

  it('Should normalize CR+LF to LF', function () {
    const md = markdownit()

    assert.strictEqual(
      md.render('# test\r\n\r\n - hello\r\n - world\r\n'),
      md.render('# test\n\n - hello\n - world\n')
    )
  })

  it('Should join text tokens inside image alt', function () {
    const md = markdownit()

    assert.strictEqual(md.render('![a \\* b](/u)'),
      '<p><img src="/u" alt="a * b"></p>\n')

    assert.strictEqual(md.render('![a &amp; b](/u)'),
      '<p><img src="/u" alt="a &amp; b"></p>\n')

    assert.strictEqual(md.render('![a &lt; b](/u)'),
      '<p><img src="/u" alt="a &lt; b"></p>\n')

    assert.strictEqual(md.render('![a \\* *b* &amp; c](/u)'),
      '<p><img src="/u" alt="a * b &amp; c"></p>\n')
  })

  it('Should escape surrogate pairs (coverage)', function () {
    const md = markdownit()

    assert.strictEqual(md.render('\\\uD835\uDC9C'), '<p>\\\uD835\uDC9C</p>\n')
    assert.strictEqual(md.render('\\\uD835x'), '<p>\\\uD835x</p>\n')
    assert.strictEqual(md.render('\\\uD835'), '<p>\\\uD835</p>\n')
  })
})

describe('Linkify', function () {
  it('Should match links without protocol when enabled (and auto-add protocol)', function () {
    const md = markdownit({ linkify: true })

    md.linkify.set({ fuzzyLink: true })

    assert.strictEqual(
      md.render('www.example.org'),
      '<p><a href="http://www.example.org">www.example.org</a></p>\n'
    )
  })

  it('Should normalize IDN in fuzzy links', function () {
    const md = markdownit({ linkify: true })

    md.linkify.set({ fuzzyLink: true })

    assert.strictEqual(
      md.render('test xn--n3h.net foo'),
      '<p>test <a href="http://xn--n3h.net">☃.net</a> foo</p>\n'
    )
  })

  it('regression test, invalid link', function () {
    const md = markdownit({ linkify: true })

    md.linkify.set({ fuzzyLink: true })

    // An invalid match could leave the inline parser at the same position
    // and cause an infinite loop.
    assert.strictEqual(
      md.render('i.org[x[x][xx: htt://a.b://a'),
      '<p><a href="http://i.org">i.org</a>[x[x][xx: htt://a.b://a</p>\n'
    )
  })
})

describe('Url normalization', function () {
  it('Should be overridable', function () {
    const md = markdownit({ linkify: true })

    md.normalizeLink = function (url) {
      assert(url.match(/example\.com/), 'wrong url passed')
      return 'LINK'
    }
    md.normalizeLinkText = function (url) {
      assert(url.match(/example\.com/), 'wrong url passed')
      return 'TEXT'
    }

    assert.strictEqual(md.render('foo@example.com'), '<p><a href="LINK">TEXT</a></p>\n')
    assert.strictEqual(md.render('http://example.com'), '<p><a href="LINK">TEXT</a></p>\n')
    assert.strictEqual(md.render('<foo@example.com>'), '<p><a href="LINK">TEXT</a></p>\n')
    assert.strictEqual(md.render('<http://example.com>'), '<p><a href="LINK">TEXT</a></p>\n')
    assert.strictEqual(md.render('[test](http://example.com)'), '<p><a href="LINK">test</a></p>\n')
    assert.strictEqual(md.render('![test](http://example.com)'), '<p><img src="LINK" alt="test"></p>\n')
  })
})

describe('Links validation', function () {
  it('Override validator, disable everything', function () {
    const md = markdownit({ linkify: true })

    md.validateLink = function () { return false }

    assert.strictEqual(md.render('foo@example.com'), '<p>foo@example.com</p>\n')
    assert.strictEqual(md.render('http://example.com'), '<p>http://example.com</p>\n')
    assert.strictEqual(md.render('<foo@example.com>'), '<p>&lt;foo@example.com&gt;</p>\n')
    assert.strictEqual(md.render('<http://example.com>'), '<p>&lt;http://example.com&gt;</p>\n')
    assert.strictEqual(md.render('[test](http://example.com)'), '<p>[test](http://example.com)</p>\n')
    assert.strictEqual(md.render('![test](http://example.com)'), '<p>![test](http://example.com)</p>\n')
  })

  it('Blocks percent-encoded schemes and colons after normalization', function () {
    const md = markdownit()

    // encoded letter inside the scheme
    assert.strictEqual(md.validateLink('java%73cript:alert(1)'), false)
    assert.strictEqual(md.validateLink('JAVASCRIPT%3Aalert(1)'), false)
    assert.strictEqual(md.validateLink('vbs%63ript:alert(1)'), false)
    assert.strictEqual(md.validateLink('d%61ta:text/html,x'), false)
    // encoded colon between scheme and rest
    assert.strictEqual(md.validateLink('javascript%3aalert(1)'), false)
    assert.strictEqual(md.validateLink('data%3atext/html,x'), false)
    // case-insensitive after lowercasing
    assert.strictEqual(md.validateLink('JaVa%73CrIpT:alert(1)'), false)
    // malformed escapes must not throw
    assert.strictEqual(md.validateLink('javascript:%zz'), false)
  })

  it('Keeps relative, fragment, query and safe absolute links allowed', function () {
    const md = markdownit()

    for (const url of [
      '',
      '/javascript:link',
      '#java%73cript:alert(1)',
      '/p?d=javascript%3aalert(1)',
      'https://example.com/?u=javascript%3ax',
      'relative/path',
      '//example.com/x',
      'mailto:user@example.com',
      'custom-scheme:whatever',
      'data:image/gif;base64,xxxx'
    ]) {
      assert.strictEqual(md.validateLink(url), true, url)
    }
  })

  it('Gives every link entry point the same verdict for the same target', function () {
    const md = markdownit({ html: true, linkify: true })
    const encoded = 'java%73cript:alert(1)'

    // No entry point may turn the dangerous target into an element.
    assert.strictEqual(md.render(`[x](${encoded})`), `<p>[x](${encoded})</p>\n`)
    assert.strictEqual(md.render(`![x](${encoded})`), `<p>![x](${encoded})</p>\n`)
    assert.strictEqual(md.render(`<${encoded}>`), `<p>&lt;${encoded}&gt;</p>\n`)
    assert.strictEqual(
      md.render(`[r]: ${encoded}\n\n[r][r]`),
      `<p>[r]: ${encoded}</p>\n<p>[r][r]</p>\n`
    )

    // The same target, delivered through a plugin-created reference stored in
    // env, is re-validated at use time rather than trusted blindly.
    const mdRef = markdownit()
    const env = { references: { R: { href: encoded, title: '' } } }
    assert.strictEqual(mdRef.render('[R]', env), '<p>[R]</p>\n')

    // A safe reference still renders through the same shared pipeline.
    const safeEnv = { references: { S: { href: 'https://example.com/', title: '' } } }
    assert.strictEqual(
      markdownit().render('[S]', safeEnv),
      '<p><a href="https://example.com/">S</a></p>\n'
    )
  })

  it('Does not let a rejected document affect the next one', function () {
    const md = markdownit({ linkify: true })
    const danger = '[bad](java%73cript:alert(1))\n\n[r]: javascript:alert(1)\n\n[r]'
    const clean = '[good](https://example.com/) plus plain text'

    const dangerOut = md.render(danger)
    const cleanOut = md.render(clean)

    // repeated renders are stable and independent of render order
    assert.strictEqual(md.render(danger), dangerOut)
    assert.strictEqual(md.render(clean), cleanOut)
    assert.strictEqual(md.render(danger), dangerOut)
    assert.strictEqual(md.render(clean), cleanOut)
    assert.ok(cleanOut.includes('href="https://example.com/"'))
    assert.ok(!cleanOut.includes('java%73cript'))
  })
})

describe('resolveLinkHref', function () {
  it('Returns the normalized href, null when rejected, and empty string when empty', function () {
    const md = markdownit()

    assert.strictEqual(md.resolveLinkHref('https://example.com/a b'), 'https://example.com/a%20b')
    assert.strictEqual(md.resolveLinkHref('java%73cript:alert(1)'), null)
    assert.strictEqual(md.resolveLinkHref('javascript:alert(1)'), null)
    // an empty destination is valid and must stay distinct from a rejection
    assert.strictEqual(md.resolveLinkHref(''), '')
  })
})

describe('maxNesting', function () {
  it('Block parser should not nest above limit', function () {
    const md = markdownit({ maxNesting: 2 })
    assert.strictEqual(
      md.render('>foo\n>>bar\n>>>baz'),
      '<blockquote>\n<p>foo</p>\n<blockquote></blockquote>\n</blockquote>\n'
    )
  })

  it('Inline parser should not nest above limit', function () {
    const md = markdownit({ maxNesting: 1 })
    assert.strictEqual(
      md.render('[`foo`]()'),
      '<p><a href="">`foo`</a></p>\n'
    )
  })

  it('Inline nesting coverage', function () {
    const md = markdownit({ maxNesting: 2 })
    assert.strictEqual(
      md.render('[[[[[[[[[[[[[[[[[[foo]()'),
      '<p>[[[[[[[[[[[[[[[[[[foo]()</p>\n'
    )
  })
})

describe('smartquotes', function () {
  const md = markdownit({
    typographer: true,

    // all strings have different length to make sure
    // we didn't accidentally count the wrong one
    quotes: ['[[[', ']]', '(((((', '))))']
  })

  it('Should support multi-character quotes', function () {
    assert.strictEqual(
      md.render('"foo" \'bar\''),
      '<p>[[[foo]] (((((bar))))</p>\n'
    )
  })

  it('Should support nested multi-character quotes', function () {
    assert.strictEqual(
      md.render('"foo \'bar\' baz"'),
      '<p>[[[foo (((((bar)))) baz]]</p>\n'
    )
  })

  it('Should support multi-character quotes in different tags', function () {
    assert.strictEqual(
      md.render('"a *b \'c *d* e\' f* g"'),
      '<p>[[[a <em>b (((((c <em>d</em> e)))) f</em> g]]</p>\n'
    )
  })
})

describe('Ordered list info', function () {
  const md = markdownit()

  function type_filter (tokens, type) {
    return tokens.filter(function (t) { return t.type === type })
  }

  it('Should mark ordered list item tokens with info', function () {
    let tokens = md.parse('1. Foo\n2. Bar\n20. Fuzz')
    assert.strictEqual(type_filter(tokens, 'ordered_list_open').length, 1)
    tokens = type_filter(tokens, 'list_item_open')
    assert.strictEqual(tokens.length, 3)
    assert.strictEqual(tokens[0].info, '1')
    assert.strictEqual(tokens[0].markup, '.')
    assert.strictEqual(tokens[1].info, '2')
    assert.strictEqual(tokens[1].markup, '.')
    assert.strictEqual(tokens[2].info, '20')
    assert.strictEqual(tokens[2].markup, '.')

    tokens = md.parse(' 1. Foo\n2. Bar\n  20. Fuzz\n 199. Flp')
    assert.strictEqual(type_filter(tokens, 'ordered_list_open').length, 1)
    tokens = type_filter(tokens, 'list_item_open')
    assert.strictEqual(tokens.length, 4)
    assert.strictEqual(tokens[0].info, '1')
    assert.strictEqual(tokens[0].markup, '.')
    assert.strictEqual(tokens[1].info, '2')
    assert.strictEqual(tokens[1].markup, '.')
    assert.strictEqual(tokens[2].info, '20')
    assert.strictEqual(tokens[2].markup, '.')
    assert.strictEqual(tokens[3].info, '199')
    assert.strictEqual(tokens[3].markup, '.')
  })
})

describe('Token attributes', function () {
  it('.attrJoin', function () {
    const md = markdownit()

    const tokens = md.parse('```')
    const t = tokens[0]

    t.attrJoin('class', 'foo')
    t.attrJoin('class', 'bar')

    assert.strictEqual(
      md.renderer.render(tokens, md.options),
      '<pre><code class="foo bar"></code></pre>\n'
    )
  })

  it('.attrSet', function () {
    const md = markdownit()

    const tokens = md.parse('```')
    const t = tokens[0]

    t.attrSet('class', 'foo')

    assert.strictEqual(
      md.renderer.render(tokens, md.options),
      '<pre><code class="foo"></code></pre>\n'
    )

    t.attrSet('class', 'bar')

    assert.strictEqual(
      md.renderer.render(tokens, md.options),
      '<pre><code class="bar"></code></pre>\n'
    )
  })

  it('.attrGet', function () {
    const md = markdownit()

    const tokens = md.parse('```')
    const t = tokens[0]

    assert.strictEqual(t.attrGet('myattr'), null)

    t.attrSet('myattr', 'myvalue')

    assert.strictEqual(t.attrGet('myattr'), 'myvalue')
  })
})
