import { parseGlossary, splitTerms, type Term } from '../../core/src/glossary.ts'
import type { Item } from '../../core/src/types.ts'
import { termProps } from './cite-preview.tsx'

/**
 * Domain terms on the board: the glossary card's terms, underlined (dotted) wherever card text
 * uses them, with their meaning in the citation popover on hover or focus.
 */

/** The board's glossary: the terms on its glossary card, if it has one. */
export function glossaryOf(items: Item[]): Term[] {
  const card = items.find(i => i.kind === 'card' && i.role === 'glossary')
  return card?.kind === 'card' ? parseGlossary(card.body) : []
}

/** Text with each glossary term marked; the term shows its meaning on hover or focus. */
export function Glossed({ text, terms }: { text: string; terms: Term[] }) {
  if (!terms.length) return <>{text}</>
  return (
    <>
      {splitTerms(text, terms).map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <span key={i} className="term" tabIndex={0} aria-label={`${part.text}: ${part.term.meaning}`} {...termProps(part.term)}>
            {part.text}
          </span>
        )
      )}
    </>
  )
}

/** The glossary card: every term and what it means here. */
export function GlossaryList({ terms }: { terms: Term[] }) {
  return (
    <dl className="glossary-list">
      {terms.map(t => (
        <div key={t.term} className="glossary-entry">
          <dt>{t.term}</dt>
          <dd>{t.meaning}</dd>
        </div>
      ))}
    </dl>
  )
}
