import type StateCore from './state_core.ts'

export default function inline (state: StateCore): void {
  const tokens = state.tokens

  // Parse inlines. Every block shares the document level link budget, so the
  // cap applies to the document as a whole and not to a single paragraph.
  for (let i = 0, l = tokens.length; i < l; i++) {
    const tok = tokens[i]
    if (tok.type === 'inline') {
      state.md.inline.parse(tok.content, state.md, state.env, tok.children!, state.inlineLinkBudget)
    }
  }
}
