/**
 * Claude Code sessions as evidence: what the person asked, what the assistant said, which tools it
 * used on which files, and which commits its `git commit` calls made.
 *
 * Sessions live as JSONL under `~/.claude/projects/<slug>/<sessionId>.jsonl`, the slug being the
 * session's cwd with every non-alphanumeric character turned into '-'. Worktree sessions sit in
 * sibling folders (`<slug>--claude-worktrees-*`) and subagents in `<slug>/<sessionId>/subagents/`.
 * Files can be hundreds of MB, so everything here streams line by line.
 *
 * Record meta, per kind:
 * - session_message: { role: 'user' | 'assistant', branch?, cwd?, subagent?, thinking? }
 * - session_tool: { role: 'assistant', tool, file?, command?, result?: 'ok' | 'error', resultExcerpt?, commits?: string[], branch?, cwd?, subagent? }
 */

import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import type { Adapter, Collected, EvidenceRecord } from './types.ts'
import { EVIDENCE_LIMITS } from './types.ts'

export type ClaudeCodeInput = {
  /** Default ~/.claude/projects. */
  projectsDir?: string
  repo?: string
  sessions?: string[]
  since?: string
  until?: string
  /** Default false. */
  includeThinking?: boolean
  /** Default true. */
  includeSubagents?: boolean
}

export type SessionSummary = {
  sessionId: string
  file: string
  cwd?: string
  gitBranch?: string
  /** The custom title, else the first real user prompt, cut to 80. */
  title: string
  startedAt: number
  endedAt: number
  messages: number
  subagents: number
}

/** A raw JSONL line, loosely typed: only the fields this module reads. */
export type SessionLine = {
  type?: string
  uuid?: string
  timestamp?: string
  sessionId?: string
  cwd?: string
  gitBranch?: string
  isMeta?: boolean
  isSidechain?: boolean
  customTitle?: string
  agentName?: string
  message?: { role?: string; content?: unknown }
}

type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }

const STRING_CUT = 300
const RESULT_EXCERPT = 400
const LINE_TYPES = /"type"\s*:\s*"(?:user|assistant|custom-title|agent-name)"/
const COMMIT_SHA = /\[[\w./-]+(?: \(root-commit\))? ([0-9a-f]{7,40})\]/g
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const FILE_TOOL_KEYS = ['file_path', 'notebook_path', 'old_string', 'new_string', 'content', 'new_source', 'replace_all', 'edits']

// --- small text helpers ---------------------------------------------------------------------------

export const slugOf = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-')

export const defaultProjectsDir = () => join(homedir(), '.claude', 'projects')

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text)

/** First words on one line, for titles. */
export const oneLine = (text: string, max = 120) => cut(text.replace(/\s+/g, ' ').trim(), Math.min(max, EVIDENCE_LIMITS.title))

/** Drop harness wrappers from a user prompt and keep what the person typed. */
export function cleanUserText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, '')
    .replace(/<\/?command-[\w-]*>/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/** Text of a tool_result's content, which is a string or a list of blocks. */
const resultText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(b => (b && typeof b === 'object' && typeof (b as Block).text === 'string' ? (b as Block).text : ''))
    .filter(Boolean)
    .join('\n')
}

const blocksOf = (content: unknown): Block[] => (Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object') : [])

/**
 * The human text of a user line, or undefined when the line is not a real prompt (meta lines,
 * tool results, harness-only content). Returns the index of the first text block for stable ids.
 */
export function userPrompt(line: SessionLine): { text: string; blockIndex: number } | undefined {
  if (line.type !== 'user' || line.isMeta) return undefined
  const content = line.message?.content
  if (typeof content === 'string') {
    const text = cleanUserText(content)
    return text ? { text, blockIndex: 0 } : undefined
  }
  const blocks = blocksOf(content)
  const first = blocks.findIndex(b => b.type === 'text')
  if (first < 0) return undefined
  const text = cleanUserText(blocks.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n'))
  return text ? { text, blockIndex: first } : undefined
}

/** The assistant's text blocks of a line, with their indexes. */
export function assistantTexts(line: SessionLine): { text: string; blockIndex: number }[] {
  if (line.type !== 'assistant') return []
  const content = line.message?.content
  if (typeof content === 'string') return content.trim() ? [{ text: content.trim(), blockIndex: 0 }] : []
  return blocksOf(content).flatMap((b, i) => (b.type === 'text' && typeof b.text === 'string' && b.text.trim() ? [{ text: b.text.trim(), blockIndex: i }] : []))
}

// --- dates and files ------------------------------------------------------------------------------

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A since/until bound in ms; a bare day as `until` covers that whole day. */
export function parseBound(value: string | undefined, end: boolean): number | undefined {
  if (!value) return undefined
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return undefined
  return end && DAY.test(value) ? ms + 86_400_000 - 1 : ms
}

const overlaps = (start: number, end: number, since?: number, until?: number) => (since === undefined || end >= since) && (until === undefined || start <= until)

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/** The project folders holding a repo's sessions: its own slug and its worktrees'. */
export async function repoFolders(projectsDir: string, repo: string): Promise<string[]> {
  const slug = slugOf(repo.replace(/\/+$/, ''))
  const names = await listDir(projectsDir)
  return names.filter(n => n === slug || n.startsWith(slug + '--claude-worktrees-')).map(n => join(projectsDir, n))
}

async function sessionFiles(folder: string): Promise<string[]> {
  return (await listDir(folder)).filter(n => n.endsWith('.jsonl')).map(n => join(folder, n))
}

async function subagentFiles(sessionFile: string): Promise<string[]> {
  const dir = join(sessionFile.slice(0, -'.jsonl'.length), 'subagents')
  return (await listDir(dir)).filter(n => n.endsWith('.jsonl')).sort().map(n => join(dir, n))
}

/** Streams the relevant lines of a JSONL file; malformed and irrelevant lines are skipped. */
export async function* readSessionLines(file: string): AsyncGenerator<SessionLine> {
  const stream = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const raw of lines) {
      // Cheap pre-filter: most bytes are api-request blobs and attachments we never parse.
      if (!LINE_TYPES.test(raw)) continue
      let line: unknown
      try {
        line = JSON.parse(raw)
      } catch {
        continue
      }
      if (line && typeof line === 'object' && !Array.isArray(line)) yield line as SessionLine
    }
  } finally {
    lines.close()
    stream.destroy()
  }
}

// --- listing sessions -----------------------------------------------------------------------------

/** One pass over a session file for its summary, or undefined when it has no messages. */
async function summarize(file: string): Promise<SessionSummary | undefined> {
  let customTitle: string | undefined
  let firstPrompt: string | undefined
  let cwd: string | undefined
  let gitBranch: string | undefined
  let sessionId: string | undefined
  let startedAt = Infinity
  let endedAt = -Infinity
  let messages = 0
  for await (const line of readSessionLines(file)) {
    if (line.type === 'custom-title' && typeof line.customTitle === 'string') customTitle = line.customTitle
    if (line.type !== 'user' && line.type !== 'assistant') continue
    const at = Date.parse(line.timestamp ?? '')
    if (!Number.isNaN(at)) {
      startedAt = Math.min(startedAt, at)
      endedAt = Math.max(endedAt, at)
    }
    cwd ??= line.cwd
    gitBranch ??= line.gitBranch
    sessionId ??= line.sessionId
    if (line.type === 'user') {
      const prompt = userPrompt(line)
      if (!prompt) continue
      firstPrompt ??= prompt.text
    } else if (line.isMeta) continue
    messages++
  }
  if (!messages || startedAt === Infinity) return undefined
  return {
    sessionId: sessionId ?? basename(file, '.jsonl'),
    file,
    cwd,
    gitBranch,
    title: oneLine(customTitle || firstPrompt || '(untitled session)', 80),
    startedAt,
    endedAt,
    messages,
    subagents: (await subagentFiles(file)).length
  }
}

/** Sessions newest first: a repo's (and its worktrees'), or every project's when no repo is given. */
export async function listSessions(input: { projectsDir?: string; repo?: string; since?: string; until?: string }): Promise<SessionSummary[]> {
  const projectsDir = input.projectsDir ?? defaultProjectsDir()
  const folders = input.repo ? await repoFolders(projectsDir, input.repo) : (await listDir(projectsDir)).map(n => join(projectsDir, n))
  const since = parseBound(input.since, false)
  const until = parseBound(input.until, true)
  const out: SessionSummary[] = []
  for (const folder of folders) {
    for (const file of await sessionFiles(folder)) {
      const summary = await summarize(file).catch(() => undefined)
      if (summary && overlaps(summary.startedAt, summary.endedAt, since, until)) out.push(summary)
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt)
}

// --- tool records ---------------------------------------------------------------------------------

/** A path relative to cwd when it is inside it, else unchanged. */
export function relativePath(file: string, cwd: string | undefined): string {
  if (!cwd || !isAbsolute(file)) return file
  const rel = relative(cwd, file)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : file
}

/** Cuts every long string in a JSON value, so a tool input stays small. */
function cutStrings(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return cut(value, STRING_CUT)
  if (depth > 4 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.slice(0, 20).map(v => cutStrings(v, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cutStrings(v, depth + 1)]))
}

/** The compact input text: file-writing tools keep only the path and the start of each body. */
function toolInputText(name: string, input: Record<string, unknown>): string {
  const kept = FILE_TOOLS.has(name) ? Object.fromEntries(FILE_TOOL_KEYS.filter(k => k in input).map(k => [k, input[k]])) : input
  return cut(JSON.stringify(cutStrings(kept)), EVIDENCE_LIMITS.text)
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

function toolFile(input: Record<string, unknown>, cwd?: string): string | undefined {
  const file = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path)
  return file ? relativePath(file, cwd) : undefined
}

/** A one-line title: `Edit src/x.ts`, `Bash: git commit -m "…"`, `Grep "pattern"`. */
export function toolTitle(name: string, input: Record<string, unknown>, file?: string): string {
  const command = str(input.command)
  if (command !== undefined) return oneLine(`${name}: ${command}`)
  const pattern = str(input.pattern)
  if (pattern !== undefined) return oneLine(`${name} "${pattern}"${file ? ` in ${file}` : ''}`)
  if (file) return oneLine(`${name} ${file}`)
  const label = str(input.description) ?? str(input.url) ?? str(input.query) ?? str(input.prompt)
  return oneLine(label ? `${name}: ${label}` : name)
}

// --- collecting -----------------------------------------------------------------------------------

/** Per-session state shared by the main file and its subagents. */
type SessionRun = {
  sessionId: string
  records: EvidenceRecord[]
  tools: Map<string, EvidenceRecord>
  full: boolean
  input: ClaudeCodeInput
  seen: Set<string>
}

/** Per-file context: which file, which subagent. */
type FileContext = { file: string; subagent?: string; records: EvidenceRecord[] }

function add(run: SessionRun, ctx: FileContext, record: EvidenceRecord): boolean {
  if (run.records.length >= EVIDENCE_LIMITS.sessionRecords) {
    run.full = true
    return false
  }
  if (run.seen.has(record.id)) return true
  run.seen.add(record.id)
  run.records.push(record)
  ctx.records.push(record)
  return true
}

function baseRecord(run: SessionRun, ctx: FileContext, line: SessionLine, blockIndex: number, at: number) {
  const meta: Record<string, unknown> = { role: line.type === 'user' ? 'user' : 'assistant' }
  if (line.gitBranch) meta.branch = line.gitBranch
  if (line.cwd) meta.cwd = line.cwd
  if (ctx.subagent) meta.subagent = ctx.subagent
  return {
    id: `cc:${run.sessionId}:${line.uuid}:${blockIndex}`,
    source: 'claude-code' as const,
    at,
    ref: { kind: 'session' as const, source: 'claude-code' as const, sessionId: run.sessionId, at: new Date(at).toISOString(), uuid: line.uuid, file: ctx.file },
    meta
  }
}

function message(run: SessionRun, ctx: FileContext, line: SessionLine, blockIndex: number, at: number, text: string, thinking = false): EvidenceRecord {
  const base = baseRecord(run, ctx, line, blockIndex, at)
  if (thinking) base.meta.thinking = true
  return { ...base, kind: 'session_message', title: oneLine(text), text: cut(text, EVIDENCE_LIMITS.text) }
}

function toolRecord(run: SessionRun, ctx: FileContext, line: SessionLine, blockIndex: number, at: number, block: Block): EvidenceRecord {
  const base = baseRecord(run, ctx, line, blockIndex, at)
  const name = block.name ?? 'tool'
  const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {}
  const file = toolFile(input, line.cwd)
  base.meta.tool = name
  if (file) base.meta.file = file
  const command = str(input.command)
  if (command !== undefined) base.meta.command = cut(command, STRING_CUT)
  return { ...base, kind: 'session_tool', title: toolTitle(name, input, file), text: toolInputText(name, input) }
}

/** Attaches a tool_result to the tool_use it answers, with commit SHAs from `git commit` output. */
function attachResult(run: SessionRun, block: Block) {
  const record = block.tool_use_id ? run.tools.get(block.tool_use_id) : undefined
  if (!record) return
  const text = resultText(block.content)
  record.meta.result = block.is_error ? 'error' : 'ok'
  record.meta.resultExcerpt = cut(text, RESULT_EXCERPT)
  const command = str(record.meta.command) ?? ''
  if (!block.is_error && /\bgit\b[\s\S]*\bcommit\b/.test(command)) {
    const commits = [...text.matchAll(COMMIT_SHA)].map(m => m[1]!)
    if (commits.length) record.meta.commits = [...new Set(commits)]
  }
  run.tools.delete(block.tool_use_id!)
}

/** Turns one line into records. Returns false once the session's cap is reached. */
function processLine(run: SessionRun, ctx: FileContext, line: SessionLine, lastAt: number): boolean {
  const at = Date.parse(line.timestamp ?? '') || lastAt
  if (line.type === 'user') {
    if (line.isMeta) return true
    for (const block of blocksOf(line.message?.content)) if (block.type === 'tool_result') attachResult(run, block)
    const prompt = userPrompt(line)
    return prompt ? add(run, ctx, message(run, ctx, line, prompt.blockIndex, at, prompt.text)) : true
  }
  if (line.type !== 'assistant' || line.isMeta) return true
  const content = line.message?.content
  if (typeof content === 'string') return content.trim() ? add(run, ctx, message(run, ctx, line, 0, at, content.trim())) : true
  const blocks = blocksOf(content)
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!
    let record: EvidenceRecord | undefined
    if (block.type === 'text' && block.text?.trim()) record = message(run, ctx, line, i, at, block.text.trim())
    else if (block.type === 'thinking' && run.input.includeThinking && block.thinking?.trim()) record = message(run, ctx, line, i, at, block.thinking.trim(), true)
    else if (block.type === 'tool_use') {
      record = toolRecord(run, ctx, line, i, at, block)
      if (block.id) run.tools.set(block.id, record)
    }
    if (record && !add(run, ctx, record)) return false
  }
  return true
}

/** A subagent's name from its meta.json sidecar, else its file name. */
function subagentName(file: string): string {
  const fallback = basename(file, '.jsonl')
  try {
    const meta = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as Record<string, unknown>
    const name = str(meta.description) || str(meta.agentType)
    return name ? oneLine(name, 80) : fallback
  } catch {
    return fallback
  }
}

async function readFileInto(run: SessionRun, ctx: FileContext): Promise<void> {
  let lastAt = 0
  for await (const line of readSessionLines(ctx.file)) {
    if (line.type === 'agent-name' && ctx.subagent && line.agentName) {
      // A name set inside the subagent's own transcript wins, also for records already made.
      ctx.subagent = oneLine(line.agentName, 80)
      for (const r of ctx.records) r.meta.subagent = ctx.subagent
      continue
    }
    if (!processLine(run, ctx, line, lastAt)) return
    lastAt = Date.parse(line.timestamp ?? '') || lastAt
  }
}

async function collectSession(sessionId: string, file: string, input: ClaudeCodeInput, warnings: string[]): Promise<EvidenceRecord[]> {
  const run: SessionRun = { sessionId, records: [], tools: new Map(), full: false, input, seen: new Set() }
  try {
    await readFileInto(run, { file, records: [] })
    if (input.includeSubagents !== false) {
      for (const sub of await subagentFiles(file)) {
        if (run.full) break
        await readFileInto(run, { file: sub, subagent: subagentName(sub), records: [] })
      }
    }
  } catch (error) {
    warnings.push(`Claude Code session ${sessionId}: could not read ${file} (${(error as Error).message})`)
  }
  if (run.full) warnings.push(`Claude Code session ${sessionId}: kept the first ${EVIDENCE_LIMITS.sessionRecords} records, the rest was cut`)
  return run.records
}

/** Finds `<id>.jsonl` in any project folder. */
async function findSessionFiles(projectsDir: string, ids: string[]): Promise<Map<string, string>> {
  const wanted = new Set(ids)
  const found = new Map<string, string>()
  for (const name of await listDir(projectsDir)) {
    for (const id of wanted) {
      const file = join(projectsDir, name, `${id}.jsonl`)
      if (!found.has(id) && existsSync(file)) found.set(id, file)
    }
    if (found.size === wanted.size) break
  }
  return found
}

async function collect(input: ClaudeCodeInput): Promise<Collected> {
  const projectsDir = input.projectsDir ?? defaultProjectsDir()
  const warnings: string[] = []
  if (!existsSync(projectsDir)) return { records: [], links: [], warnings: [`No Claude Code sessions folder at ${projectsDir}`] }
  const targets = new Map<string, string>()
  const ids = [...new Set(input.sessions ?? [])].filter(id => /^[\w-]+$/.test(id) || (warnings.push(`Claude Code session id "${id}" is not a valid id`), false))
  if (ids.length) {
    const found = await findSessionFiles(projectsDir, ids)
    for (const id of ids) {
      const file = found.get(id)
      if (file) targets.set(id, file)
      else warnings.push(`Claude Code session ${id} was not found under ${projectsDir}`)
    }
  }
  if (input.repo && (input.since || input.until)) {
    if (!(await repoFolders(projectsDir, input.repo)).length) warnings.push(`No Claude Code sessions recorded for ${input.repo}`)
    for (const s of await listSessions({ projectsDir, repo: input.repo, since: input.since, until: input.until })) if (!targets.has(s.sessionId)) targets.set(s.sessionId, s.file)
  }
  const records: EvidenceRecord[] = []
  for (const [id, file] of targets) records.push(...(await collectSession(id, file, input, warnings)))
  return { records, links: [], warnings }
}

export const claudeCodeAdapter: Adapter<ClaudeCodeInput> = { source: 'claude-code', collect }
