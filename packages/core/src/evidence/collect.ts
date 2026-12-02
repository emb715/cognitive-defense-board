import type { BoardStore } from '../store.ts'
import { planBoardAdapter } from './plan-board.ts'
import type { EvidenceStore } from './store.ts'
import type { Adapter, ChangeScope, Collected, CommandRunner, EvidenceLink, EvidenceRecord } from './types.ts'

/** The adapters a collection uses. Injected, so tests can swap any of them. */
export type Adapters = {
  git: Adapter<{ repo: string; scope: ChangeScope; run?: CommandRunner; blame?: boolean }>
  github: Adapter<{ repo: string; scope: ChangeScope; shas?: string[]; run?: CommandRunner }>
  claudeCode: Adapter<{ projectsDir?: string; repo?: string; sessions?: string[]; since?: string; until?: string }>
  transcript: Adapter<Array<{ id: string; name?: string; text: string; importedAt?: number }>>
}

export type CollectOptions = { run?: CommandRunner; projectsDir?: string; github?: boolean }

const safely = async (name: string, work: () => Promise<Collected>): Promise<Collected> => {
  try {
    return await work()
  } catch (error) {
    return { records: [], links: [], warnings: [`${name} failed: ${error instanceof Error ? error.message : String(error)}`] }
  }
}

/**
 * Gather everything a change's scope names, from every source, then join the sources: a session
 * that ran `git commit` made that commit; a session that edited a file touched the commits that
 * later changed it; a PR contains its commits (the GitHub adapter says so already).
 */
export async function collectChange(
  boards: BoardStore,
  evidence: EvidenceStore,
  changeId: string,
  adapters: Adapters,
  options: CollectOptions = {}
): Promise<{ records: number; links: number; redactions: number; warnings: string[] }> {
  const { scope } = evidence.change(changeId)
  const batches: Collected[] = []

  if (scope.repo && (scope.commits || scope.branch || scope.since || scope.until)) {
    batches.push(await safely('git', () => adapters.git.collect({ repo: scope.repo!, scope, run: options.run })))
  }
  const shas = batches.flatMap(b => b.records).filter(r => r.kind === 'commit').map(r => String(r.meta.sha ?? ''))
  if (scope.repo && options.github !== false && (scope.prs?.length || scope.branch || scope.since || scope.until || shas.length)) {
    batches.push(await safely('github', () => adapters.github.collect({ repo: scope.repo!, scope, shas, run: options.run })))
  }
  // PRs name their commits; read those from git too, so a PR-only scope still gets diffs and blame.
  if (scope.repo) {
    const have = new Set(batches.flatMap(b => b.records).filter(r => r.kind === 'commit').map(r => String(r.meta.sha ?? '')))
    const fromPrs = [
      ...new Set(
        batches
          .flatMap(b => b.records)
          .filter(r => r.kind === 'pr')
          .flatMap(r => (Array.isArray(r.meta.commits) ? (r.meta.commits as string[]) : []))
          .filter(sha => /^[0-9a-f]{40}$/.test(sha) && !have.has(sha))
      )
    ]
    if (fromPrs.length) {
      batches.push(await safely('git (PR commits)', () => adapters.git.collect({ repo: scope.repo!, scope: { repo: scope.repo, commits: { shas: fromPrs }, paths: scope.paths }, run: options.run })))
    }
  }

  if (scope.sessions?.length || (scope.repo && (scope.since || scope.until))) {
    batches.push(
      await safely('claude-code', () =>
        adapters.claudeCode.collect({ projectsDir: options.projectsDir, repo: scope.repo, sessions: scope.sessions, since: scope.since, until: scope.until })
      )
    )
  }
  if (scope.transcripts?.length) {
    const stored = evidence.transcripts(scope.transcripts)
    const missing = scope.transcripts.filter(id => !stored.some(t => t.id === id))
    batches.push(await safely('transcripts', () => adapters.transcript.collect(stored)))
    if (missing.length) batches.push({ records: [], links: [], warnings: [`Transcripts not found: ${missing.join(', ')}`] })
  }
  if (scope.planBoard) {
    batches.push(await safely('plan board', () => planBoardAdapter.collect({ store: boards, board: scope.planBoard! })))
  }

  batches.push({ records: [], links: joinSources(batches.flatMap(b => b.records)), warnings: [] })
  return evidence.saveCollected(changeId, batches)
}

/** Links between sources that no single adapter can see. */
export function joinSources(records: EvidenceRecord[]): EvidenceLink[] {
  const links: EvidenceLink[] = []
  const commits = records.filter(r => r.kind === 'commit')
  const files = records.filter(r => r.kind === 'file_change')
  const tools = records.filter(r => r.kind === 'session_tool')

  // A session ran `git commit` and its output named the commit.
  for (const tool of tools) {
    const shorts = Array.isArray(tool.meta.commits) ? (tool.meta.commits as string[]) : []
    for (const short of shorts) {
      const commit = commits.find(c => String(c.meta.sha ?? '').startsWith(short))
      if (commit) links.push({ from: tool.id, to: commit.id, why: 'made' })
    }
  }

  // A session edited a file; the first commit after the edit that changed the same file "touches" it.
  const editing = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
  for (const tool of tools) {
    const file = typeof tool.meta.file === 'string' ? tool.meta.file : ''
    if (!file || !editing.has(String(tool.meta.tool))) continue
    const next = files
      // Commit dates have one-second resolution; allow that much, not more.
      .filter(f => f.at >= tool.at - 2_000 && sameFile(String(f.meta.path ?? ''), file))
      .sort((a, b) => a.at - b.at)[0]
    if (next) links.push({ from: tool.id, to: next.id, why: 'touches' })
  }
  return dedupe(links)
}

/** A repo-relative path and a path a session saw (relative to its cwd, maybe absolute). */
function sameFile(repoPath: string, seen: string): boolean {
  if (!repoPath || !seen) return false
  const a = repoPath.replace(/^\.\//, '')
  const b = seen.replace(/^\.\//, '')
  return a === b || b.endsWith(`/${a}`) || a.endsWith(`/${b}`)
}

function dedupe(links: EvidenceLink[]): EvidenceLink[] {
  const seen = new Set<string>()
  return links.filter(l => {
    const key = `${l.from}|${l.to}|${l.why}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
