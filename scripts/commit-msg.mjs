// Checks a commit message against this repo's conventions (see docs/commits.md).
// Used by .githooks/commit-msg; exported for tests. No dependencies.

export const TYPES = ['feat', 'fix', 'docs', 'test', 'refactor', 'perf', 'build', 'ci', 'chore', 'style', 'revert']
export const SCOPES = ['core', 'web', 'mcp', 'store', 'adapters', 'whathappened', 'defense', 'agents', 'docs', 'repo']
export const MAX_SUBJECT = 72

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9-]+)\))?(?<breaking>!)?: (?<summary>.+)$/

/** Messages git writes itself pass as they are. */
const AUTOMATIC = /^(Merge |Revert "|fixup! |squash! |amend! )/

/** Attribution that must never land in this repo's history. */
const ATTRIBUTION = [
  { pattern: /^co-authored-by:/im, why: 'no Co-Authored-By trailers' },
  // A footer line, not a sentence that mentions one.
  { pattern: /^\s*(?:🤖\s*)?generated (?:with|by) \[?claude/imu, why: 'no "Generated with Claude Code" footers' },
  { pattern: /^\s*🤖/mu, why: 'no robot attribution lines' }
]

/** Drop comment lines and everything below git's scissors line, as git does. */
export function stripComments(raw) {
  const lines = []
  for (const line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^# -+ >8 -+$/.test(line)) break
    if (!line.startsWith('#')) lines.push(line)
  }
  return lines.join('\n').trim()
}

/** Every problem with a message; an empty list means it passes. */
export function check(raw) {
  const message = stripComments(raw)
  if (!message) return ['the message is empty']
  const problems = []
  for (const { pattern, why } of ATTRIBUTION) if (pattern.test(message)) problems.push(why)

  const [subject, second, ...body] = message.split('\n')
  if (AUTOMATIC.test(subject)) return problems

  const header = HEADER.exec(subject)
  if (!header) {
    problems.push(`the subject must read "type(scope): summary", e.g. "feat(core): add the git adapter"`)
  } else {
    const { type, scope, summary } = header.groups
    if (!TYPES.includes(type)) problems.push(`unknown type "${type}"; use one of: ${TYPES.join(', ')}`)
    if (scope && !SCOPES.includes(scope)) problems.push(`unknown scope "${scope}"; use one of: ${SCOPES.join(', ')} (or none)`)
    if (/^[A-Z][a-z]/.test(summary)) problems.push('start the summary in lower case')
    if (/\.$/.test(summary)) problems.push('end the summary without a full stop')
  }
  if (subject.length > MAX_SUBJECT) problems.push(`keep the subject within ${MAX_SUBJECT} characters (it has ${subject.length})`)
  if (second !== undefined && second.trim() !== '') problems.push('leave a blank line between the subject and the body')
  if (body.some(line => line.length > 100 && !/https?:\/\//.test(line))) problems.push('wrap body lines at 100 characters')
  return problems
}
