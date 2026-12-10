/**
 * The glossary: domain terms a change uses ("installment", "GlobalQuestDate") with a one-sentence
 * meaning. The board writes them on one card, a line per term; the board and the brief find them
 * in card text so a reader can hover a term for its meaning. Pure: no markup.
 */

export type Term = { term: string; meaning: string }

/** The glossary card's title. */
export const GLOSSARY_TITLE = 'Glossary'
const SEP = ' — '

/** The glossary card's body: `term — meaning`, one per line. */
export const glossaryBody = (terms: Term[]) => terms.map(t => `${t.term}${SEP}${t.meaning.replace(/\s*\n\s*/g, ' ')}`).join('\n')

/** A glossary card's body back into its terms; a line without a meaning is skipped. */
export function parseGlossary(body: string): Term[] {
  const out: Term[] = []
  for (const line of body.split('\n')) {
    const at = line.indexOf(SEP)
    if (at <= 0) continue
    const term = line.slice(0, at).trim()
    const meaning = line.slice(at + SEP.length).trim()
    if (term && meaning && !out.some(t => t.term.toLowerCase() === term.toLowerCase())) out.push({ term, meaning })
  }
  return out
}

/**
 * Whether a term is matched exactly as written. Identifier-like terms (a capital past the first
 * letter, a digit or an underscore: GlobalQuestDate, max_hp) are; plain words (installment,
 * Quest log) match in any case and also in the plural.
 */
export const exactCase = (term: string) => /[A-Z]/.test(term.slice(1)) || /[\d_]/.test(term)

const OPEN = new Set(['(', '"', "'", '“', '‘', '['])
const CLOSE = new Set([')', '"', "'", '”', '’', ',', ';', ':', '!', '?', '.', ']'])
const space = (ch: string | undefined) => ch === undefined || /\s/.test(ch)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export type TermMatch = { start: number; end: number; term: Term }

/**
 * Where terms appear in text: whole words only (a term inside a path, a call or a longer
 * identifier is code, not prose), never inside `backticks`, longest term first, no overlaps.
 */
export function findTerms(text: string, terms: Term[]): TermMatch[] {
  if (!text || !terms.length) return []
  const code: Array<[number, number]> = [...text.matchAll(/`[^`\n]*`/g)].map(m => [m.index!, m.index! + m[0].length])
  const out: TermMatch[] = []
  const free = (s: number, e: number) => !code.some(([a, b]) => s < b && e > a) && !out.some(m => s < m.end && e > m.start)
  for (const term of [...terms].sort((a, b) => b.term.length - a.term.length)) {
    if (!term.term.trim()) continue
    const exact = exactCase(term.term)
    const plural = !exact && /^[\p{L} -]+$/u.test(term.term) ? '(?:e?s)?' : ''
    const re = new RegExp(escapeRe(term.term) + plural, exact ? 'gu' : 'giu')
    for (const m of text.matchAll(re)) {
      const start = m.index!
      const end = start + m[0].length
      // Before: the start, a space, or opening punctuation that itself follows a space.
      let i = start - 1
      while (i >= 0 && OPEN.has(text[i]!)) i -= 1
      // After: the end, a space, or closing punctuation followed by one ("installment." ends a sentence; "date.now" is code).
      let j = end
      while (j < text.length && CLOSE.has(text[j]!)) j += 1
      if (space(text[i]) && space(text[j]) && free(start, end)) out.push({ start, end, term })
    }
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Text cut into plain runs and matched terms, in order, for a renderer to wrap the terms. */
export function splitTerms(text: string, terms: Term[]): Array<string | { text: string; term: Term }> {
  const out: Array<string | { text: string; term: Term }> = []
  let at = 0
  for (const m of findTerms(text, terms)) {
    if (m.start > at) out.push(text.slice(at, m.start))
    out.push({ text: text.slice(m.start, m.end), term: m.term })
    at = m.end
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}
