// Main parser class

import * as utils from './common/utils.ts'
import * as helpers from './helpers/index.ts'
import Token from './token.ts'
import Ruler from './ruler.ts'
import Renderer from './renderer.ts'
import ParserCore from './parser_core.ts'
import StateCore from './rules_core/state_core.ts'
import ParserBlock from './parser_block.ts'
import StateBlock from './rules_block/state_block.ts'
import ParserInline from './parser_inline.ts'
import StateInline from './rules_inline/state_inline.ts'
import { LinkifyIt } from 'linkify-it'
import * as mdurl from 'mdurl'
import punycode from 'punycode.js'

import cfg_default from './presets/default.ts'
import cfg_zero from './presets/zero.ts'
import cfg_commonmark from './presets/commonmark.ts'
import type { Env, MarkdownItOptions } from './types.ts'

const config = {
  default: cfg_default,
  zero: cfg_zero,
  commonmark: cfg_commonmark
}

type MarkdownItPresetName = keyof typeof config

/**
 * Parser preset containing options and enabled rules for each parser component.
 */
export interface MarkdownItPreset {
  options?: Required<MarkdownItOptions>
  components?: {
    core?: {
      rules?: string[]
    }
    block?: {
      rules?: string[]
    }
    inline?: {
      rules?: string[]
      rules2?: string[]
    }
  }
}

type MarkdownItComponentName = keyof NonNullable<MarkdownItPreset['components']>

//
// This validator can prohibit more than really needed to prevent XSS. It's a
// tradeoff to keep code simple and to be secure by default.
//
// If you need different setup - override validator method as you wish. Or
// replace it with dummy function and use external sanitizer.
//

const BAD_PROTO_RE = /^(vbscript|javascript|file|data):/
const GOOD_DATA_RE = /^data:image\/(gif|png|jpeg|webp);/

const RECODE_HOSTNAME_FOR = ['http:', 'https:', 'mailto:']

// Link reference definitions belong to exactly one document. `env` is owned
// by the caller and may be reused for a whole batch of documents (or for
// retries of a failed one), so the table must be detached before parsing and
// committed only when the complete core chain succeeds. Without that, a later
// document would resolve labels from an earlier one, and an exception midway
// would leave a partially filled table behind.
//
// Parses can nest when a rule starts another document with the same `env`.
// The depth map lets the inner call put the outer document's in-progress table
// back, so it is not replaced by the nested document's own definitions.
const activeDocumentParses = new WeakMap<Env, number>()

interface ReferenceScope {
  depth: number
  existed: boolean
  references: Env['references']
}

// Env is normally a plain object, but `parse()` historically tolerated being
// called without one for input that never touches it.
function isEnvObject (env: unknown): env is Env {
  return env !== null && (typeof env === 'object' || typeof env === 'function')
}

function enterReferenceScope (env: Env): ReferenceScope | null {
  if (!isEnvObject(env)) { return null }

  const depth = activeDocumentParses.get(env) ?? 0
  const scope: ReferenceScope = {
    depth,
    existed: Object.prototype.hasOwnProperty.call(env, 'references'),
    references: env.references
  }

  // A fresh table is created by the reference rule only if definitions are
  // actually found. Whatever was there before belongs to another document (or
  // is an explicit injection) and must not be visible to this parse.
  delete env.references
  activeDocumentParses.set(env, depth + 1)

  return scope
}

function leaveReferenceScope (env: Env, scope: ReferenceScope | null, committed: boolean): void {
  if (!scope || !isEnvObject(env)) { return }

  const depth = activeDocumentParses.get(env)! - 1
  if (depth <= 0) {
    activeDocumentParses.delete(env)
  } else {
    activeDocumentParses.set(env, depth)
  }

  // A nested parse only borrows `env`; the outer document's table has to be
  // back in place when it returns, whether it succeeded or not. A top-level
  // parse publishes its own table on success and rolls back on failure.
  if (scope.depth > 0 || !committed) {
    if (scope.existed) {
      env.references = scope.references
    } else {
      delete env.references
    }
  }
}

// Render already-parsed tokens. Rendering is part of the document's lifetime:
// a renderer rule may render another document with the same `env`, which would
// replace this one's table. Put it back so the document that owns `env` keeps
// its own result.
function renderTokens (
  md: MarkdownIt,
  tokens: Token[],
  env: Env | undefined
): string {
  if (!isEnvObject(env)) {
    return md.renderer.render(tokens, md.options, env)
  }

  const existed = Object.prototype.hasOwnProperty.call(env, 'references')
  const references = env.references

  try {
    return md.renderer.render(tokens, md.options, env)
  } finally {
    if (existed) {
      env.references = references
    } else {
      delete env.references
    }
  }
}

/**
 * Parses Markdown into tokens and renders them to HTML.
 *
 * @category Main
 */
class MarkdownIt {
  /**
   * Instance of {@link ParserInline}. You may need it to add new rules when
   * writing plugins. For simple rules control use {@link MarkdownIt.disable}
   * and {@link MarkdownIt.enable}.
   */
  inline = new ParserInline()

  /**
   * Instance of {@link ParserBlock}. You may need it to add new rules when
   * writing plugins. For simple rules control use {@link MarkdownIt.disable}
   * and {@link MarkdownIt.enable}.
   */
  block = new ParserBlock()

  /**
   * Instance of {@link ParserCore} chain executor. You may need it to add new
   * rules when writing plugins. For simple rules control use
   * {@link MarkdownIt.disable} and {@link MarkdownIt.enable}.
   */
  core = new ParserCore()

  /**
   * Instance of {@link Renderer}. Use it to modify output look. Or to add rendering
   * rules for new token types, generated by plugins.
   *
   * See {@link Renderer} docs and
   * [source code](https://github.com/markdown-it/markdown-it/blob/master/src/renderer.ts).
   *
   * @example
   * ```javascript
   * import MarkdownIt from 'markdown-it'
   * const md = new MarkdownIt()
   *
   * function myToken(tokens, idx, options, env, self) {
   *   //...
   *   return result;
   * };
   *
   * md.renderer.rules['my_token'] = myToken
   * ```
   */
  renderer = new Renderer()

  /**
   * [linkify-it](https://github.com/markdown-it/linkify-it) instance.
   * Used by [linkify](https://github.com/markdown-it/markdown-it/blob/master/src/rules_core/linkify.ts)
   * rule.
   */
  linkify = new LinkifyIt()

  /**
   * Link validation function. CommonMark allows too much in links. By default
   * we disable `javascript:`, `vbscript:`, `file:` schemas, and almost all `data:...` schemas
   * except some embedded image types.
   *
   * You can change this behaviour:
   *
   * @example
   * ```javascript
   * import MarkdownIt from 'markdown-it'
   * const md = new MarkdownIt()
   *
   * // enable everything
   * md.validateLink = function () { return true; }
   * ```
   */
  validateLink (url: string): boolean {
    // url should be normalized at this point, and existing entities are decoded
    const str = url.trim().toLowerCase()

    return BAD_PROTO_RE.test(str) ? GOOD_DATA_RE.test(str) : true
  }

  /**
   * Function used to encode link url to a machine-readable format,
   * which includes url-encoding, punycode, etc.
   */
  normalizeLink (url: string): string {
    // Each url part should be encoded separately, with proper encoder
    const parsed = mdurl.parse(url, true)

    if (parsed.hostname) {
      // Encode hostnames in urls like:
      // `http://host/`, `https://host/`, `mailto:user@host`, `//host/`
      //
      // We don't encode unknown schemas, because it's likely that we encode
      // something we shouldn't (e.g. `skype:name` treated as `skype:host`)
      //
      if (!parsed.protocol || RECODE_HOSTNAME_FOR.indexOf(parsed.protocol) >= 0) {
        try {
          parsed.hostname = punycode.toASCII(parsed.hostname)
        } catch (er) { /**/ }
      }
    }

    if (parsed.auth) parsed.auth = mdurl.encode(parsed.auth)
    if (parsed.hostname) parsed.hostname = mdurl.encode(parsed.hostname)
    if (parsed.pathname) parsed.pathname = mdurl.encode(parsed.pathname)
    if (parsed.search) parsed.search = mdurl.encode(parsed.search)
    if (parsed.hash) parsed.hash = mdurl.encode(parsed.hash)

    return mdurl.format(parsed)
  }

  /**
   * Function used to decode link url to a human-readable format`
   */
  normalizeLinkText (url: string): string {
    const parsed = mdurl.parse(url, true)

    if (parsed.hostname) {
      // Encode hostnames in urls like:
      // `http://host/`, `https://host/`, `mailto:user@host`, `//host/`
      //
      // We don't encode unknown schemas, because it's likely that we encode
      // something we shouldn't (e.g. `skype:name` treated as `skype:host`)
      //
      if (!parsed.protocol || RECODE_HOSTNAME_FOR.indexOf(parsed.protocol) >= 0) {
        try {
          parsed.hostname = punycode.toUnicode(parsed.hostname)
        } catch (er) { /**/ }
      }
    }

    // add '%' to exclude list because of https://github.com/markdown-it/markdown-it/issues/720
    return mdurl.decode(mdurl.format(parsed), mdurl.decode.defaultChars + '%')
  }

  // Expose utils & helpers for easy acces from plugins

  /**
   * Assorted utility functions, useful to write plugins. See details
   * [here](https://github.com/markdown-it/markdown-it/blob/master/src/common/utils.ts).
   */
  utils = utils

  /**
   * Link components parser functions, useful to write plugins. See details
   * [here](https://github.com/markdown-it/markdown-it/blob/master/src/helpers).
   */
  helpers = Object.assign({}, helpers)

  declare options: Required<MarkdownItOptions>

  constructor (
    ...args:
      | []
      | [options: MarkdownItOptions]
      | [presetName: MarkdownItPresetName, options?: MarkdownItOptions]
  ) {
    const [presetNameOrOptions, options] = args

    if (typeof presetNameOrOptions === 'string') {
      this.configure(presetNameOrOptions)
      if (options) { this.set(options) }
    } else {
      this.configure('default')
      this.set(presetNameOrOptions || {})
    }
  }

  /**
   * Set parser options (in the same format as in constructor). Probably, you
   * will never need it, but you can change options after constructor call.
   *
   * __Note:__ To achieve the best possible performance, don't modify a
   * `markdown-it` instance options on the fly. If you need multiple configurations
   * it's best to create multiple instances and initialize each with separate
   * config.
   *
   * @example
   * ```javascript
   * import MarkdownIt from 'markdown-it'
   *
   * const md = new MarkdownIt()
   *   .set({ html: true, breaks: true })
   *   .set({ typographer: true })
   * ```
   */
  set (options: MarkdownItOptions): this {
    Object.assign(this.options, options)
    return this
  }

  /**
   * Batch load of all options and compenent settings. This is internal method,
   * and you probably will not need it. But if you will - see available presets
   * and data structure [here](https://github.com/markdown-it/markdown-it/tree/master/src/presets)
   *
   * We strongly recommend to use presets instead of direct config loads. That
   * will give better compatibility with next versions.
   */
  configure (presets: MarkdownItPresetName | MarkdownItPreset): this {
    let p: MarkdownItPreset

    if (typeof presets === 'string') {
      const presetName = presets
      p = config[presetName]
      if (!p) { throw new Error(`Wrong 'markdown-it' preset "${presetName}", check name`) }
    } else {
      p = presets
    }

    if (!p) { throw new Error('Wrong `markdown-it` preset, can\'t be empty') }

    if (p.options) { this.options = { ...p.options } }

    const components = p.components
    if (components) {
      const componentNames: MarkdownItComponentName[] = ['core', 'block', 'inline']
      componentNames.forEach((name) => {
        const rules = components[name]?.rules
        if (rules) {
          this[name].ruler.enableOnly(rules)
        }
      })

      const rules2 = components.inline?.rules2
      if (rules2) {
        this.inline.ruler2.enableOnly(rules2)
      }
    }
    return this
  }

  /**
   * Enable list or rules. It will automatically find appropriate components,
   * containing rules with given names. If rule not found, and `ignoreInvalid`
   * not set - throws exception.
   *
   * @example
   * ```javascript
   * import MarkdownIt from 'markdown-it'
   *
   * const md = new MarkdownIt()
   *   .enable(['sub', 'sup'])
   *   .disable('smartquotes')
   * ```
   */
  enable (list: string | string[], ignoreInvalid = false): this {
    let result: string[] = []

    if (!Array.isArray(list)) { list = [list] }

    const chains: MarkdownItComponentName[] = ['core', 'block', 'inline']
    chains.forEach((chain) => {
      result = result.concat(this[chain].ruler.enable(list, true))
    })

    result = result.concat(this.inline.ruler2.enable(list, true))

    const missed = list.filter((name) => result.indexOf(name) < 0)

    if (missed.length && !ignoreInvalid) {
      throw new Error(`MarkdownIt. Failed to enable unknown rule(s): ${missed}`)
    }

    return this
  }

  /**
   * The same as {@link MarkdownIt.enable}, but turn specified rules off.
   */
  disable (list: string | string[], ignoreInvalid = false): this {
    let result: string[] = []

    if (!Array.isArray(list)) { list = [list] }

    const chains: MarkdownItComponentName[] = ['core', 'block', 'inline']
    chains.forEach((chain) => {
      result = result.concat(this[chain].ruler.disable(list, true))
    })

    result = result.concat(this.inline.ruler2.disable(list, true))

    const missed = list.filter((name) => result.indexOf(name) < 0)

    if (missed.length && !ignoreInvalid) {
      throw new Error(`MarkdownIt. Failed to disable unknown rule(s): ${missed}`)
    }
    return this
  }

  /**
   * Load specified plugin with given params into current parser instance.
   * It's just a sugar to call `plugin(md, params)` with curring.
   *
   * @example
   * ```javascript
   * import MarkdownIt from 'markdown-it'
   * import iterator from 'markdown-it-for-inline'
   *
   * const md = new MarkdownIt()
   *   .use(iterator, 'foo_replace', 'text', function (tokens, idx) {
   *     tokens[idx].content = tokens[idx].content.replace(/foo/g, 'bar')
   *   })
   * ```
   */
  use<Params extends unknown[]> (
    plugin: (md: this, ...params: Params) => void,
    ...params: Params
  ): this {
    plugin.apply(plugin, [this, ...params])
    return this
  }

  /**
   * Parse input string and return list of block tokens (special token type
   * "inline" will contain list of inline tokens). You should not call this
   * method directly, until you write custom renderer (for example, to produce
   * AST).
   *
   * `env` is used to pass data between "distributed" rules and return additional
   * metadata like reference info, needed for the renderer. It also can be used to
   * inject data in specific cases. Usually, you will be ok to pass `{}`,
   * and then pass updated object to renderer.
   *
   * Link reference definitions in `env.references` belong to this call only:
   * an `env` reused for several documents does not carry them over, and a
   * failed parse leaves the previous table untouched.
   */
  parse (src: string, env: Env): Token[] {
    if (typeof src !== 'string') {
      throw new Error('Input data should be a String')
    }

    const scope = enterReferenceScope(env)
    let committed = false

    try {
      const state = new this.core.State(src, this, env)

      this.core.process(state)

      // The document parsed completely, so its reference table is final.
      committed = true
      return state.tokens
    } finally {
      leaveReferenceScope(env, scope, committed)
    }
  }

  /**
   * Render markdown string into html. It does all magic for you :).
   *
   * `env` can be used to inject additional metadata (`{}` by default).
   * But you will not need it with high probability. See also comment
   * in {@link MarkdownIt.parse}.
   */
  render (src: string, env: Env = {}): string {
    const tokens = this.parse(src, env)

    return renderTokens(this, tokens, env)
  }

  /**
   * The same as {@link MarkdownIt.parse} but skip all block rules. It returns
   * the block tokens list with the single `inline` element, containing parsed
   * inline tokens in `children` property. Also updates `env` object.
   */
  parseInline (src: string, env: Env): Token[] {
    const scope = enterReferenceScope(env)
    let committed = false

    try {
      const state = new this.core.State(src, this, env)

      state.inlineMode = true
      this.core.process(state)

      committed = true
      return state.tokens
    } finally {
      leaveReferenceScope(env, scope, committed)
    }
  }

  /**
   * Similar to {@link MarkdownIt.render} but for single paragraph content.
   * Result will NOT be wrapped into `<p>` tags.
   */
  renderInline (src: string, env: Env = {}): string {
    return renderTokens(this, this.parseInline(src, env), env)
  }

  static Token = Token
  static Ruler = Ruler
  static Renderer = Renderer
  static ParserCore = ParserCore
  static StateCore = StateCore
  static ParserBlock = ParserBlock
  static StateBlock = StateBlock
  static ParserInline = ParserInline
  static StateInline = StateInline
}

export default MarkdownIt
