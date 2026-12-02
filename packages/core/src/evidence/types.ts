/**
 * Evidence: what happened, as records that each point back to where they came from.
 *
 * Every adapter turns its source (Claude Code transcripts, pasted chats, git, GitHub, plan boards)
 * into `EvidenceRecord`s. Every record carries a `ref`, its provenance: a commit SHA and file:line,
 * a PR comment URL, a session id plus message timestamp, a board item. Cards on a "What happened"
 * board cite records by id; a card that cites none is labelled "inferred".
 */

export type SourceKind = 'claude-code' | 'transcript' | 'git' | 'github' | 'plan-board'

export type RecordKind =
  | 'commit' // one commit
  | 'file_change' // one file in one commit, with its hunks
  | 'blame' // who last wrote lines a change touched, before the change
  | 'ref' // a branch or tag pointing into the range
  | 'pr' // a pull request: title, body, state, branch
  | 'pr_comment' // a review comment (with path:line) or a conversation comment
  | 'review' // a review verdict (approved, changes requested) and its body
  | 'check' // a CI check run and its conclusion
  | 'issue' // an issue a PR closes
  | 'session_message' // what a person or the assistant said in a session
  | 'session_tool' // a tool the assistant used: which file it edited, which command it ran
  | 'plan_item' // a note, action or section of a plan board
  | 'dependent' // code outside the change, at its last commit, that uses something the change touched
  | 'code' // one line of code at the change's last commit that a finding points at (a sequence step's call site)

/** Where a record came from, precisely enough to open it again. */
export type EvidenceRef =
  | { kind: 'commit'; repo: string; sha: string; path?: string; line?: number; lineEnd?: number }
  | { kind: 'ref'; repo: string; name: string; sha: string }
  | { kind: 'github'; url: string; repo: string; number?: number; path?: string; line?: number }
  | { kind: 'session'; source: 'claude-code' | 'transcript'; sessionId: string; at: string; uuid?: string; file?: string; index?: number }
  | { kind: 'plan'; board: string; item: string }

export type EvidenceRecord = {
  /** Stable: the same source item always gets the same id, so collecting twice does not duplicate. */
  id: string
  source: SourceKind
  kind: RecordKind
  /** When it happened, ms since epoch (commit author date, comment time, message timestamp). */
  at: number
  ref: EvidenceRef
  /** One line: a commit subject, a PR title, the first words of a message. */
  title: string
  /** The excerpt worth reading: a body, a comment, a message, a patch excerpt. Capped. */
  text: string
  /** Kind-specific facts. Keep it small and JSON. Documented per kind in each adapter. */
  meta: Record<string, unknown>
}

/** A link between two records an adapter or the pipeline could establish (PR contains commit, session made commit). */
export type EvidenceLink = { from: string; to: string; why: 'contains' | 'made' | 'touches' | 'answers' | 'closes' | 'mentions' }

export type Collected = {
  records: EvidenceRecord[]
  links: EvidenceLink[]
  /** What could not be collected and why, for the person to read ("gh is not signed in"). */
  warnings: string[]
}

/** Runs a program by argv, never through a shell. Swapped for a fake in tests. */
export type CommandRunner = (
  argv: readonly string[],
  options?: { cwd?: string; input?: string; timeoutMs?: number }
) => Promise<{ code: number; stdout: string; stderr: string }>

// --- the scope of a piece of finished work -------------------------------------------------------

/**
 * What a "change" covers. Any combination; each adapter reads the parts it understands.
 * Dates are ISO strings (a day like 2026-11-30 or a full timestamp).
 */
export type ChangeScope = {
  /** Absolute path of the git repository the work happened in. */
  repo?: string
  /** Commit range `A..B`, or a list of SHAs. */
  commits?: { range?: string; shas?: string[] }
  /** A branch: its commits not on `base` (default: the repo's default branch). */
  branch?: { name: string; base?: string }
  /** Pull request numbers in the repo's GitHub remote. */
  prs?: number[]
  /** A date range. Applies to commits, merged PRs and sessions that the other parts don't name. */
  since?: string
  until?: string
  /** Claude Code session ids (from ~/.claude/projects). */
  sessions?: string[]
  /** Pasted or exported transcripts, stored by id when added. */
  transcripts?: string[]
  /** A plan board this work started from. */
  planBoard?: string
  /** Optional: only files under these paths count. */
  paths?: string[]
}

/** Limits every adapter respects, so a big range stays bounded. */
export const EVIDENCE_LIMITS = {
  text: 4000,
  title: 200,
  commits: 400,
  filesPerCommit: 60,
  patchPerFile: 3000,
  blameFiles: 20,
  prs: 60,
  commentsPerPr: 200,
  sessionRecords: 3000,
  transcriptChars: 2_000_000
} as const

export type Adapter<Input> = {
  source: SourceKind
  collect(input: Input): Promise<Collected>
}
