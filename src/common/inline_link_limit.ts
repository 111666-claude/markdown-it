// Bounded inline link processing.
//
// A document that contains a very large number of inline links would otherwise
// produce several tokens per link before rendering starts, so memory grows
// without bound with the input. The budget below caps the number of links one
// document may create. It is allocated per document (see `StateCore`), never
// stored on the parser instance, so a document that hits the cap can not leak
// its counter or a partially parsed link into the next document.

/** Default cap on the number of inline links parsed per document. */
export const DEFAULT_MAX_INLINE_LINKS = 4096

/**
 * Per-document counter of produced inline links.
 *
 * The same object is shared by every inline block of one document, so separate
 * paragraphs count towards one cumulative limit.
 */
export interface InlineLinkBudget {
  /** Maximum number of links this document may produce. */
  limit: number
  /** Number of links produced so far. */
  used: number
}

/** Creates a budget for a single document. */
export function createInlineLinkBudget (limit: number | undefined): InlineLinkBudget {
  return {
    limit: typeof limit === 'number' && limit >= 0 ? Math.floor(limit) : DEFAULT_MAX_INLINE_LINKS,
    used: 0
  }
}

/** True when this document may not produce any more links. */
export function isInlineLinkLimitReached (budget: InlineLinkBudget): boolean {
  return budget.used >= budget.limit
}

/**
 * Reserves one link from the budget.
 *
 * Returns `false` when the cap has been reached. Callers must not emit
 * anything for a rejected link.
 */
export function consumeInlineLink (budget: InlineLinkBudget): boolean {
  if (budget.used >= budget.limit) { return false }
  budget.used++
  return true
}
