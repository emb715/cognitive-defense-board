import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { snapshotAt, topFolders } from '../agents/snapshot.ts'
import type { Change, EvidenceStore } from '../evidence/store.ts'
import type { EvidenceRecord } from '../evidence/types.ts'
import type { Sequence } from './findings.ts'

/**
 * Anchor each sequence step to the line of code that does it, in the code as it was at the
 * change's last commit. A model is good at naming the file and function but not at line numbers,
 * so the line is looked up: the symbol's definition or call nearest the line it gave, else that
 * line if it exists. Each anchor becomes a `code` evidence record holding the real line, so a step
 * can never cite code that isn't there. A step that can't be found stays unanchored.
 */
export async function anchorSequences(evidence: EvidenceStore, change: Change, records: EvidenceRecord[], sequences: Sequence[], home: string): Promise<Sequence[]> {
  const repo = change.scope.repo
  const last = records.filter(r => r.kind === 'commit').sort((a, b) => b.at - a.at)[0]
  const sha = last ? String(last.meta.sha ?? '') : ''
  if (!repo || !sha || sequences.length === 0) return sequences
  const snap = await snapshotAt(repo, sha, await topFolders(repo, sha), home)
  if (!snap) return sequences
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
  const anchored = sequences.map(seq => ({
    ...seq,
    steps: seq.steps.map(step => {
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
          meta: { symbol: step.symbol, sequence: seq.title, step: step.label }
        })
      }
      return { ...step, line: at, anchored: true, evidence: [id, ...step.evidence.filter(e => e !== id)], inferred: false }
    })
  }))
  if (out.length) evidence.addRecords(change.id, out)
  return anchored
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const baseName = (symbol?: string) => {
  const name = symbol?.split(/::|\.|#/).filter(Boolean).at(-1)?.replace(/\(.*$/, '').trim()
  return name && /^[\w$]{3,}$/.test(name) ? name : undefined
}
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
  const name = symbol?.split(/::|\.|#/).filter(Boolean).at(-1)?.replace(/\(.*$/, '').trim()
  if (name && /^[\w$]+$/.test(name)) {
    const word = new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`)
    const defines = new RegExp(`\\b(fn|function|def|func|class|struct|enum|trait|interface|type|const|let|var|Sub|Function|signal)\\s+${escape(name)}(?![\\w$])|${escape(name)}\\s*[:=]\\s*(async\\s*)?(function|\\()`)
    const hits: Array<{ line: number; score: number }> = []
    text.forEach((l, i) => {
      if (!word.test(l)) return
      const trimmed = l.trim()
      if (/^(\/\/|#|\*|\/\*|--|')/.test(trimmed)) return
      hits.push({ line: i + 1, score: defines.test(l) ? 0 : 1 })
    })
    if (hits.length) {
      // Nearest to the hint when there is one; otherwise prefer the definition, then the first use.
      const best = hint ? hits.sort((a, b) => Math.abs(a.line - hint) - Math.abs(b.line - hint) || a.score - b.score)[0]! : hits.sort((a, b) => a.score - b.score || a.line - b.line)[0]!
      return best.line
    }
  }
  return hint && hint <= text.length && text[hint - 1]!.trim() ? hint : undefined
}
