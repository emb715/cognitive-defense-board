import type { EvidenceRecord, EvidenceRef } from './types.ts'

/** How a citation reads, where it opens, and what to run to open it locally when there's no URL. */
export type Citation = { label: string; href?: string; open?: string }

const short = (sha: string) => sha.slice(0, 7)
const lines = (line?: number, end?: number) => (line ? (end && end !== line ? `:${line}-${end}` : `:${line}`) : '')
const day = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 16).replace('T', ' ')
}

/** "owner/name" of a GitHub remote, from a repo's evidence when the git adapter recorded it. */
export function githubRepoFrom(records: EvidenceRecord[]): string | undefined {
  for (const r of records) if (r.ref.kind === 'github') return r.ref.repo
  return undefined
}

/** A citation for one piece of evidence: commit SHA and file:line, PR comment URL, session id and time, board item. */
export function cite(ref: EvidenceRef, ghRepo?: string): Citation {
  switch (ref.kind) {
    case 'commit': {
      const label = `${short(ref.sha)}${ref.path ? ` ${ref.path}${lines(ref.line, ref.lineEnd)}` : ''}`
      if (!ghRepo) return { label, open: ref.path ? `git -C ${ref.repo} show ${short(ref.sha)} -- ${ref.path}` : `git -C ${ref.repo} show ${short(ref.sha)}` }
      const href = ref.path
        ? `https://github.com/${ghRepo}/blob/${ref.sha}/${ref.path.split('/').map(encodeURIComponent).join('/')}${ref.line ? `#L${ref.line}${ref.lineEnd && ref.lineEnd !== ref.line ? `-L${ref.lineEnd}` : ''}` : ''}`
        : `https://github.com/${ghRepo}/commit/${ref.sha}`
      return { label, href }
    }
    case 'ref':
      return { label: `${ref.name} @ ${short(ref.sha)}`, href: ghRepo ? `https://github.com/${ghRepo}/commit/${ref.sha}` : undefined }
    case 'github': {
      const where = ref.path ? ` ${ref.path}${lines(ref.line)}` : ''
      const what = /#pullrequestreview-|#discussion_r|\/comments?\b|#issuecomment-/.test(ref.url) ? ' comment' : ''
      return { label: `${ref.number ? `#${ref.number}` : ref.repo}${what}${where}`, href: ref.url }
    }
    case 'session':
      return ref.source === 'claude-code'
        ? { label: `session ${ref.sessionId.slice(0, 8)} · ${day(ref.at)}`, open: `claude --resume ${ref.sessionId}` }
        : { label: `transcript ${ref.sessionId.slice(0, 10)} #${(ref.index ?? 0) + 1}` }
    case 'plan':
      return { label: `plan item ${ref.item}`, href: `#/board/${ref.board}` }
  }
}

/** Only http(s) links are ever handed to a page or a model as a link. */
export const safeHref = (href?: string) => (href && /^https:\/\//.test(href) ? href : href?.startsWith('#/') ? href : undefined)
