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

type RulerState = Array<{
  name: string
  enabled: boolean
  fn: (...args: any[]) => unknown
  alt: string[]
}>

interface InstallSnapshot {
  props: Map<string, unknown>
  options: Required<MarkdownItOptions>
  helpers: Record<string, unknown>
  rulers: Array<{ ruler: Ruler<any, any>, rules: RulerState }>
  rendererRules: Record<string, unknown>
}

// Plugins are identified by their function plus the arguments they were
// installed with. Installing the same plugin twice with the same arguments
// must not stack rules or output; installing it again with different
// arguments (e.g. a container name) remains a legitimate, distinct install.
//
// Arguments are compared structurally for plain objects and arrays, because
// callers often rebuild an equivalent options object on each call.
function sameValue (a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) { return true }
  if (depth > 4 || a === null || b === null) { return false }
  if (typeof a !== 'object' || typeof b !== 'object') { return false }

  const proto = Object.getPrototypeOf(a)
  if (proto !== Object.getPrototypeOf(b)) { return false }
  if (proto !== Object.prototype && proto !== null && !Array.isArray(a)) { return false }

  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) { return false }
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], (b as unknown[])[i], depth + 1)) { return false }
    }
    return true
  }

  const aKeys = Object.keys(a as Record<string, unknown>)
  const bKeys = Object.keys(b as Record<string, unknown>)
  if (aKeys.length !== bKeys.length) { return false }

  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) { return false }
    if (!sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1)) {
      return false
    }
  }

  return true
}

function sameParams (a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) { return false }

  for (let i = 0; i < a.length; i++) {
    if (!sameValue(a[i], b[i])) { return false }
  }

  return true
}

interface RuleEffect {
  name: string
  fn: unknown
}

interface RulerEffect {
  ruler: Ruler<any, any>
  rules: RuleEffect[]
}

// Only the entries a plugin actually changed are recorded. A repeated install
// is skipped when those entries are still in place; if they were removed or
// replaced (an uninstall), the plugin is applied again.
interface PluginEffects {
  renderer: RuleEffect[]
  rulers: RulerEffect[]
}

interface RenderSnapshot {
  renderer: Renderer
  options: Required<MarkdownItOptions>
  helpers: Record<string, unknown>
  rendererRules: Record<string, unknown>
  rulers: Array<{ ruler: Ruler<any, any>, rules: RulerState }>
}

interface InstalledPlugin {
  plugin: Function
  params: unknown[]
  effects: PluginEffects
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

  /**
   * Plugins already installed on this instance, together with the arguments
   * they were installed with. Used to keep repeated `use()` calls idempotent.
   *
   * @internal
   */
  declare __plugins__: InstalledPlugin[]

  constructor (
    ...args:
      | []
      | [options: MarkdownItOptions]
      | [presetName: MarkdownItPresetName, options?: MarkdownItOptions]
  ) {
    const [presetNameOrOptions, options] = args

    // Keep bookkeeping out of the public surface (serialization, enumeration).
    Object.defineProperty(this, '__plugins__', {
      value: [],
      writable: true,
      configurable: true
    })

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
   * Capture the configuration a plugin can affect, so a failed install can be
   * rolled back completely instead of leaving a half-applied plugin behind
   * for the next document.
   */
  /** @internal */
  __snapshot__ (): InstallSnapshot {
    const props = new Map<string, unknown>()
    for (const name of Object.getOwnPropertyNames(this)) {
      props.set(name, (this as unknown as Record<string, unknown>)[name])
    }

    // Copy the install log: a nested `use()` inside the plugin must be rolled
    // back as well, and it would otherwise mutate the captured array.
    props.set('__plugins__', this.__plugins__.slice())

    return {
      props,
      options: { ...this.options },
      helpers: { ...this.helpers } as Record<string, unknown>,
      rulers: this.__saveRulers__(),
      rendererRules: { ...this.renderer.rules }
    }
  }

  /** @internal */
  __restore__ (snapshot: InstallSnapshot): void {
    const self = this as unknown as Record<string, unknown>

    // Drop anything the plugin added; values captured below are re-applied.
    for (const name of Object.getOwnPropertyNames(this)) {
      if (!snapshot.props.has(name)) { delete self[name] }
    }
    for (const [name, value] of snapshot.props) {
      if (name === '__plugins__') {
        // Keep the internal log hidden from enumeration after the rollback.
        Object.defineProperty(this, '__plugins__', {
          value,
          writable: true,
          configurable: true
        })
        continue
      }
      self[name] = value
    }

    this.options = { ...snapshot.options }
    this.helpers = { ...snapshot.helpers } as typeof this.helpers

    this.__restoreRulers__(snapshot.rulers)

    const rendererRules = this.renderer.rules
    for (const name of Object.keys(rendererRules)) {
      if (!(name in snapshot.rendererRules)) { delete rendererRules[name] }
    }
    Object.assign(rendererRules, snapshot.rendererRules)
  }

  /** @internal */
  __saveRulers__ (): RenderSnapshot['rulers'] {
    return [
      this.core.ruler,
      this.block.ruler,
      this.inline.ruler,
      this.inline.ruler2
    ].map(ruler => ({ ruler, rules: ruler.save() as RulerState }))
  }

  /** @internal */
  __restoreRulers__ (rulers: RenderSnapshot['rulers']): void {
    for (const { ruler, rules } of rulers) {
      (ruler as unknown as { restore: (state: RulerState) => void }).restore(rules)
    }
  }

  /**
   * Snapshot the configuration a document render can reach through plugin
   * rules. A render that fails mid-way restores it, so the failure cannot
   * leak into the next document.
   */
  /** @internal */
  __captureRender__ (): RenderSnapshot {
    return {
      renderer: this.renderer,
      options: { ...this.options },
      helpers: { ...this.helpers } as Record<string, unknown>,
      rendererRules: { ...this.renderer.rules },
      rulers: this.__saveRulers__()
    }
  }

  /** @internal */
  __restoreRender__ (snapshot: RenderSnapshot): void {
    this.renderer = snapshot.renderer
    this.options = { ...snapshot.options }
    this.helpers = { ...snapshot.helpers } as typeof this.helpers

    const rendererRules = this.renderer.rules
    for (const name of Object.keys(rendererRules)) {
      if (!(name in snapshot.rendererRules)) { delete rendererRules[name] }
    }
    Object.assign(rendererRules, snapshot.rendererRules)

    this.__restoreRulers__(snapshot.rulers)
  }

  /**
   * Load specified plugin with given params into current parser instance.
   * It's just a sugar to call `plugin(md, params)` with curring.
   *
   * Installation is transactional: if the plugin throws, every change it made
   * to this instance is rolled back, so later documents render with the rules
   * that were in effect before the failed call. Installing the same plugin
   * with the same params again is a no-op, so repeated calls cannot stack
   * rules or output.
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
    for (const installed of this.__plugins__) {
      if (installed.plugin !== plugin || !sameParams(installed.params, params)) { continue }
      if (this.__isInstalled__(installed.effects)) { return this }
    }

    const snapshot = this.__snapshot__()
    let effects: PluginEffects

    try {
      plugin.apply(plugin, [this, ...params])
      effects = this.__diff__(snapshot)
    } catch (err) {
      this.__restore__(snapshot)
      throw err
    }

    this.__plugins__.push({ plugin, params, effects })

    return this
  }

  /**
   * Compare the current configuration with a snapshot, keeping only the
   * entries the plugin changed.
   */
  /** @internal */
  __diff__ (snapshot: InstallSnapshot): PluginEffects {
    const renderer: RuleEffect[] = []
    const rendererRules = this.renderer.rules as Record<string, unknown>

    for (const name of Object.keys(rendererRules)) {
      if (rendererRules[name] !== snapshot.rendererRules[name]) {
        renderer.push({ name, fn: rendererRules[name] })
      }
    }

    const rulers: RulerEffect[] = []
    for (const { ruler, rules } of snapshot.rulers) {
      const current = (ruler as unknown as { __rules__: RulerState }).__rules__
      const previous = new Map(rules.map(rule => [rule.name, rule]))
      const changed: RuleEffect[] = []

      for (const rule of current) {
        const old = previous.get(rule.name)
        if (!old || old.fn !== rule.fn) {
          changed.push({ name: rule.name, fn: rule.fn })
        }
      }

      if (changed.length) { rulers.push({ ruler, rules: changed }) }
    }

    return { renderer, rulers }
  }

  /**
   * Check whether the entries a plugin installed are still configured. This
   * keeps `use()` idempotent, yet lets the same plugin be installed again
   * after its rules were removed.
   */
  /** @internal */
  __isInstalled__ (effects: PluginEffects): boolean {
    if (!effects) { return false }

    const rendererRules = this.renderer.rules as Record<string, unknown>
    for (const { name, fn } of effects.renderer) {
      if (!(name in rendererRules)) { return false }
      if (rendererRules[name] !== fn) { return false }
    }

    for (const { ruler, rules } of effects.rulers) {
      const current = (ruler as unknown as { __rules__: RulerState }).__rules__

      for (const { name, fn } of rules) {
        const rule = current.find(entry => entry.name === name)
        if (!rule || rule.fn !== fn) { return false }
      }
    }

    return true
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
   */
  parse (src: string, env: Env): Token[] {
    const snapshot = this.__captureRender__()

    try {
      return this.__parse__(src, env)
    } catch (err) {
      this.__restoreRender__(snapshot)
      throw err
    }
  }

  /** @internal */
  __parse__ (src: string, env: Env): Token[] {
    if (typeof src !== 'string') {
      throw new Error('Input data should be a String')
    }

    const state = new this.core.State(src, this, env)

    this.core.process(state)

    return state.tokens
  }

  /**
   * Render markdown string into html. It does all magic for you :).
   *
   * `env` can be used to inject additional metadata (`{}` by default).
   * But you will not need it with high probability. See also comment
   * in {@link MarkdownIt.parse}.
   *
   * Rendering is isolated per document: if a rule throws, the renderer and
   * option state are restored, so the next document starts from the rules
   * that were installed before this call.
   */
  render (src: string, env: Env = {}): string {
    const snapshot = this.__captureRender__()

    try {
      return this.renderer.render(this.__parse__(src, env), this.options, env)
    } catch (err) {
      this.__restoreRender__(snapshot)
      throw err
    }
  }

  /**
   * The same as {@link MarkdownIt.parse} but skip all block rules. It returns
   * the block tokens list with the single `inline` element, containing parsed
   * inline tokens in `children` property. Also updates `env` object.
   */
  parseInline (src: string, env: Env): Token[] {
    const snapshot = this.__captureRender__()

    try {
      return this.__parseInline__(src, env)
    } catch (err) {
      this.__restoreRender__(snapshot)
      throw err
    }
  }

  /** @internal */
  __parseInline__ (src: string, env: Env): Token[] {
    const state = new this.core.State(src, this, env)

    state.inlineMode = true
    this.core.process(state)

    return state.tokens
  }

  /**
   * Similar to {@link MarkdownIt.render} but for single paragraph content.
   * Result will NOT be wrapped into `<p>` tags.
   */
  renderInline (src: string, env: Env = {}): string {
    const snapshot = this.__captureRender__()

    try {
      return this.renderer.render(this.__parseInline__(src, env), this.options, env)
    } catch (err) {
      this.__restoreRender__(snapshot)
      throw err
    }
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
