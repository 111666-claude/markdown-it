import Token from '../token.ts'
import { createInlineLinkBudget, type InlineLinkBudget } from '../common/inline_link_limit.ts'
import type MarkdownIt from '../markdownit.ts'
import type { Env } from '../types.ts'

/** Mutable state passed through the core rules chain. */
class StateCore {
  declare src: string
  declare env: Env
  tokens: Token[] = []
  inlineMode = false
  declare md: MarkdownIt

  // One link budget per document, shared by every inline block. It lives on
  // the state (which is created per parse), never on the parser instance, so
  // no counter, buffer or half parsed link can cross a document boundary.
  inlineLinkBudget: InlineLinkBudget

  // re-export Token class to use in core rules
  Token = Token

  constructor (src: string, md: MarkdownIt, env: Env) {
    this.src = src
    this.env = env
    this.md = md // link to parser instance
    this.inlineLinkBudget = createInlineLinkBudget(md.options.maxInlineLinks)
  }
}

export default StateCore
