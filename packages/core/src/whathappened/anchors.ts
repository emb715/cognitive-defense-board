import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { snapshotAt, topFolders } from '../agents/snapshot.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import type { Lifecycle, Sequence } from './findings.ts'

/**
 * Anchor each sequence step to the line of code that does it, in the code as it was at the
 * change's last commit. A model is good at naming the file and function but not at line numbers,
 * so the line is looked up: the symbol's definition or call nearest the line it gave, else that
 * line if it exists. Each anchor becomes a `code` evidence record holding the real line, so a step
 * can never cite code that isn't there. A step that can't be found stays unanchored.
 */
export async function anchorSequences(evidence: EvidenceStore, change: Change, records: EvidenceRecord[], sequences: Sequence[], home: string): Promise<Sequence[]> {
  const groups = await anchorGroups(evidence, change, records, sequences.map(seq => ({ title: seq.title, kind: 'sequence', steps: seq.steps })), home)
  return groups ? sequences.map((seq, i) => ({ ...seq, steps: groups[i]! })) : sequences
}

/** The same for a lifecycle's transitions: each move found at the line that makes it (its trigger stands in for a step's label). */
export async function anchorLifecycles(evidence: EvidenceStore, change: Change, records: EvidenceRecord[], lifecycles: Lifecycle[], home: string): Promise<Lifecycle[]> {
  const groups = await anchorGroups(evidence, change, records, lifecycles.map(l => ({ title: l.name, kind: 'lifecycle', steps: l.transitions.map(t => ({ ...t, label: t.trigger })) })), home)
  return groups ? lifecycles.map((l, i) => ({ ...l, transitions: groups[i]!.map(({ label: _label, ...t }) => t) })) : lifecycles
}

type Anchorable = { path?: string; symbol?: string; line?: number; label: string; evidence: string[]; inferred: boolean; anchored?: boolean }

/** Anchor every step of every group in one snapshot; null when there is nothing to read the code from. */
async function anchorGroups<T extends Anchorable>(evidence: EvidenceStore, change: Change, records: EvidenceRecord[], groups: Array<{ title: string; kind: 'sequence' | 'lifecycle'; steps: T[] }>, home: string): Promise<T[][] | null> {
  const repo = change.scope.repo
  const last = records.filter(r => r.kind === 'commit').sort((a, b) => b.at - a.at)[0]
  const sha = last ? String(last.meta.sha ?? '') : ''
  if (!repo || !sha || groups.length === 0) return null
  const snap = await snapshotAt(repo, sha, await topFolders(repo, sha), home)
  if (!snap) return null
  const root = realpathSync(snap.path)
  const files = new Map<string, string[] | null>()
  const lines = (path: string) => {
    if (!files.has(path)) {
      const full = normalize(join(root, path))
      files.set(path, full.startsWith(root + sep) && existsSync(full) ? readFileSync(full, 'utf8').split('\n') : null)
    }
    return files.get(path)!
  }
  const out: EvidenceRecord[] = []
  let index: string[] | null = null
  /** The one file in the snapshot that defines this symbol, when the named file is wrong. */
  const definedIn = (symbol?: string): string | undefined => {
    const name = baseName(symbol)
    if (!name) return undefined
    index ??= listFiles(root)
    const defines = definitionPattern(name)
    const hits = index.filter(rel => {
      const text = lines(rel)
      return text?.some(l => defines.test(l) && !isComment(l))
    })
    return hits.length === 1 ? hits[0] : undefined
  }
  const anchored = groups.map(seq =>
    seq.steps.map((step): T => {
      if (!step.path && !step.symbol) return { ...step, anchored: false }
      let path = step.path
      let text = path ? lines(path) : null
      let at = text ? findLine(text, step.symbol, step.line) : undefined
      // The model named the wrong file, or none: look the symbol's definition up across the code.
      if (!at && step.symbol) {
        const found = definedIn(step.symbol)
        if (found) {
          path = found
          text = lines(found)
          at = text ? findLine(text, step.symbol) : undefined
        }
      }
      // Last, the step's own label (`AdminCommand::GlobalQuestDate { now }`, `message 2123`), but only
      // inside the file the model named: a label is a weaker signal than a symbol.
      if (!at && step.path && lines(step.path)) {
        path = step.path
        text = lines(step.path)
        at = findLine(text!, step.label, step.line)
      }
      if (!at || !text || !path) return { ...step, anchored: false }
      step = { ...step, path }
      const id = `code:${sha.slice(0, 12)}:${step.path}:${at}`
      if (!out.some(r => r.id === id)) {
        out.push({
          id,
          source: 'git',
          kind: 'code',
          at: last!.at,
          ref: { kind: 'commit', repo, sha, path: step.path, line: at },
          title: `${step.path}:${at}`,
          text: text[at - 1]!.trim().slice(0, 240),
          meta: { symbol: step.symbol, [seq.kind]: seq.title, step: step.label }
        })
      }
      return { ...step, line: at, anchored: true, evidence: [id, ...step.evidence.filter(e => e !== id)], inferred: false }
    })
  )
  if (out.length) evidence.addRecords(change.id, out)
  return anchored
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const STOP = new Set(['via', 'and', 'the', 'then', 'with', 'for', 'from', 'into', 'self', 'Self', 'pub', 'let', 'mut', 'new', 'now', 'out', 'msg'])

/**
 * The names to look for in a step's symbol, best first. A model writes symbols loosely:
 * `AdminCommand::GlobalQuestDate { now }`, `MarkBossDead via BossIndex`, or a legacy name whose
 * port is snake_case. So: the last segment of the first path, then the other identifiers, each
 * also as snake_case, and message ids (numbers of 4+ digits) last.
 */
export function symbolCandidates(symbol?: string): string[] {
  if (!symbol) return []
  const bare = symbol.replace(/\{[^}]*\}|\([^)]*\)|<[^>]*>/g, ' ')
  const first = bare.trim().split(/\s+/)[0] ?? ''
  const lead = first.split(/::|\.|#/).filter(Boolean).at(-1)
  const ident = (w: string) => /^[A-Za-z_$][\w$]{2,}$/.test(w) && !STOP.has(w)
  // Past the lead, only words that look like code (CamelCase, snake_case, or long) so prose can't anchor a step.
  const codeLike = (w: string) => /[a-z][A-Z]|_|^[A-Z][a-z]+[A-Z]/.test(w) || w.length >= 8
  // A lone word is a name (`spawn`); the first word of a phrase is only one if it looks like code.
  const single = !/\s/.test(bare.trim())
  const words = [lead && (single || codeLike(lead)) ? lead : undefined, ...bare.split(/[^\w$]+/).filter(codeLike)].filter((w): w is string => !!w && ident(w))
  const numbers = bare.match(/\b\d{4,}\b/g) ?? []
  const out: string[] = []
  for (const w of words) {
    if (!out.includes(w)) out.push(w)
    const snake = w.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase()
    if (snake !== w && snake.includes('_') && !out.includes(snake)) out.push(snake)
  }
  return [...out, ...numbers.filter(n => !out.includes(n))]
}
const baseName = (symbol?: string) => symbolCandidates(symbol).find(c => !/^\d/.test(c))
const definitionPattern = (name: string) =>
  new RegExp(`\\b(fn|function|def|func|class|struct|enum|trait|interface|type|const|Sub|Function|signal)\\s+${escape(name)}(?![\\w$])|^\\s*(pub(\\([^)]*\\))?\\s+)?(async\\s+)?${escape(name)}\\s*[:=]\\s*(async\\s*)?(function|\\()`)
const isComment = (line: string) => /^\s*(\/\/|#|\*|\/\*|--|')/.test(line)
const TEXT = /\.(rs|ts|tsx|js|jsx|mjs|py|go|gd|cs|java|kt|swift|rb|php|c|cc|cpp|h|hpp|bas|cls|frm|sql|lua)$/i

/** Source files under the snapshot, repo-relative. Symlinks are not followed. */
function listFiles(root: string, dir = '', out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    if (name.startsWith('.') || name === 'node_modules') continue
    const rel = dir ? `${dir}/${name}` : name
    const st = lstatSync(join(root, rel), { throwIfNoEntry: false })
    if (!st) continue
    if (st.isDirectory()) listFiles(root, rel, out)
    else if (st.isFile() && TEXT.test(name) && out.length < 20_000) out.push(rel)
  }
  return out
}

/** The 1-based line for a step: the symbol nearest the hint (a definition first), else the hint itself. */
export function findLine(text: string[], symbol?: string, hint?: number): number | undefined {
  for (const name of symbolCandidates(symbol)) {
    const at = lineOf(text, name, hint)
    if (at) return at
  }
  return hint && hint <= text.length && text[hint - 1]!.trim() ? hint : undefined
}

/** The line for one name: the use nearest the hint (a definition first on ties), else the definition, else the first use. */
function lineOf(text: string[], name: string, hint?: number): number | undefined {
  const word = new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`)
  const defines = new RegExp(`\\b(fn|function|def|func|class|struct|enum|trait|interface|type|const|let|var|Sub|Function|signal)\\s+${escape(name)}(?![\\w$])|${escape(name)}\\s*[:=]\\s*(async\\s*)?(function|\\()`)
  const hits: Array<{ line: number; score: number }> = []
  text.forEach((l, i) => {
    if (!word.test(l)) return
    if (/^(\/\/|#|\*|\/\*|--|')/.test(l.trim())) return
    hits.push({ line: i + 1, score: defines.test(l) ? 0 : 1 })
  })
  if (!hits.length) return undefined
  const best = hint ? hits.sort((a, b) => Math.abs(a.line - hint) - Math.abs(b.line - hint) || a.score - b.score)[0]! : hits.sort((a, b) => a.score - b.score || a.line - b.line)[0]!
  return best.line
}
