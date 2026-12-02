/**
 * Pasted or exported chat transcripts as evidence: one record per message.
 *
 * `parseTranscript` recognises, in order: a Claude.ai export (JSON with `chat_messages`), generic
 * JSON messages ({role, content}), Claude Code JSONL, text with speaker labels ("User:", "**Claude:**",
 * "## Assistant"), and as a last resort the whole text as one user message.
 *
 * Record meta: session_message { role: 'user' | 'assistant' | 'system' | 'tool', format, transcript? }
 */

import { assistantTexts, oneLine, userPrompt } from './claude-code.ts'
import type { SessionLine } from './claude-code.ts'
import type { Adapter, Collected, EvidenceRecord } from './types.ts'
import { EVIDENCE_LIMITS } from './types.ts'

export type TranscriptMessage = { role: 'user' | 'assistant' | 'system' | 'tool'; text: string; at?: string }

export type TranscriptInput = { id: string; name?: string; text: string; importedAt?: number }

type Parsed = { format: string; messages: TranscriptMessage[] }
type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

/** Text of a content field: a string, or blocks carrying `text`. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map(b => (typeof b === 'string' ? b : isObj(b) && (b.type === undefined || b.type === 'text') ? (str(b.text) ?? '') : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
}

const timeOf = (o: Obj) => str(o.created_at) ?? str(o.timestamp) ?? str(o.at) ?? str(o.time)

/** user/human/you/me are the person; system and tool stay themselves; the rest is the assistant. */
export function mapRole(label: string): TranscriptMessage['role'] {
  const l = label.toLowerCase()
  if (l === 'user' || l === 'human' || l === 'you' || l === 'me') return 'user'
  if (l === 'system') return 'system'
  if (l === 'tool' || l === 'function') return 'tool'
  return 'assistant'
}

// --- (1) Claude.ai export -------------------------------------------------------------------------

const isConversation = (v: unknown): v is Obj => isObj(v) && Array.isArray(v.chat_messages)

function claudeAi(json: unknown): Parsed | undefined {
  const conversations = Array.isArray(json) && json.length && json.every(isConversation) ? json : isConversation(json) ? [json] : undefined
  if (!conversations) return undefined
  const messages: TranscriptMessage[] = []
  for (const conv of conversations) {
    const chat = (conv.chat_messages as unknown[]).filter(isObj)
    if (conversations.length > 1) {
      const name = str(conv.name) || '(untitled conversation)'
      messages.push({ role: 'system', text: `Conversation: ${name}`, at: str(conv.created_at) ?? (chat[0] ? timeOf(chat[0]) : undefined) })
    }
    for (const m of chat) {
      const text = str(m.text)?.trim() || contentText(m.content)
      if (text) messages.push({ role: mapRole(str(m.sender) ?? 'assistant'), text, at: timeOf(m) })
    }
  }
  return { format: 'claude-ai-export', messages }
}

// --- (2) generic JSON -----------------------------------------------------------------------------

function genericJson(json: unknown): Parsed | undefined {
  const list = Array.isArray(json) ? json : isObj(json) && Array.isArray(json.messages) ? json.messages : undefined
  if (!list || !list.length || !list.every(m => isObj(m) && typeof m.role === 'string')) return undefined
  const messages = (list as Obj[]).flatMap(m => {
    const text = contentText(m.content)
    return text ? [{ role: mapRole(m.role as string), text, at: timeOf(m) }] : []
  })
  return { format: 'json-messages', messages }
}

// --- (3) Claude Code JSONL ------------------------------------------------------------------------

function claudeCodeJsonl(text: string): Parsed | undefined {
  const lines: SessionLine[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    try {
      const line = JSON.parse(raw)
      if (isObj(line)) lines.push(line as SessionLine)
    } catch {
      // A pasted file often ends with a half line.
    }
  }
  if (!lines.some(l => l.type === 'user' || l.type === 'assistant')) return undefined
  const messages: TranscriptMessage[] = []
  for (const line of lines) {
    const prompt = userPrompt(line)
    if (prompt) messages.push({ role: 'user', text: prompt.text, at: line.timestamp })
    if (!line.isMeta) for (const t of assistantTexts(line)) messages.push({ role: 'assistant', text: t.text, at: line.timestamp })
  }
  return { format: 'claude-code-jsonl', messages }
}

// --- (4) labelled text ----------------------------------------------------------------------------

const LABELS = 'Human|User|You|Me|Assistant|Claude|AI|ChatGPT|Model|HUMAN|USER|YOU|ME|ASSISTANT|CLAUDE|CHATGPT|MODEL'
const HEADING = new RegExp(`^#{1,6}\\s+(?:\\*\\*)?(${LABELS})(?:\\*\\*)?\\s*:?\\s*$`)
const BOLD = new RegExp(`^\\*\\*(${LABELS})(?::\\*\\*|\\*\\*\\s*:)\\s*(.*)$`)
const BOLD_ALONE = new RegExp(`^\\*\\*(${LABELS})\\*\\*\\s*$`)
const PLAIN = new RegExp(`^(${LABELS}):\\s*(.*)$`)

/** A speaker label at the start of a line, and the rest of that line. */
function labelOf(line: string): { label: string; rest: string } | undefined {
  const trimmed = line.trim()
  const m = HEADING.exec(trimmed) ?? BOLD_ALONE.exec(trimmed)
  if (m) return { label: m[1]!, rest: '' }
  const n = BOLD.exec(trimmed) ?? PLAIN.exec(trimmed)
  return n ? { label: n[1]!, rest: n[2] ?? '' } : undefined
}

function labelledText(text: string): Parsed | undefined {
  const lines = text.split(/\r?\n/)
  const labels = lines.map(labelOf)
  const count = labels.filter(Boolean).length
  const firstReal = lines.findIndex(l => l.trim())
  // One stray "Model: x" line in prose is not a transcript; a labelled first line or two labels is.
  if (!count || (count < 2 && !labels[firstReal])) return undefined
  const messages: TranscriptMessage[] = []
  let role: TranscriptMessage['role'] | undefined
  let buffer: string[] = []
  const flush = () => {
    const body = buffer.join('\n').trim()
    if (body) messages.push({ role: role ?? 'system', text: body })
    buffer = []
  }
  lines.forEach((line, i) => {
    const label = labels[i]
    if (!label) return void buffer.push(line)
    flush()
    role = mapRole(label.label)
    if (label.rest) buffer.push(label.rest)
  })
  flush()
  return { format: 'labelled-text', messages }
}

// --- parse ----------------------------------------------------------------------------------------

/** Detects the transcript's format and splits it into messages. */
export function parseTranscript(text: string): { format: string; messages: TranscriptMessage[] } {
  const trimmed = text.trim()
  if (/^[[{]/.test(trimmed)) {
    let json: unknown
    try {
      json = JSON.parse(trimmed)
    } catch {
      json = undefined
    }
    if (json !== undefined) {
      const parsed = claudeAi(json) ?? genericJson(json)
      if (parsed) return parsed
    } else if (trimmed.startsWith('{')) {
      const parsed = claudeCodeJsonl(trimmed)
      if (parsed) return parsed
    }
  }
  return labelledText(text) ?? { format: 'plain-text', messages: trimmed ? [{ role: 'user', text: trimmed }] : [] }
}

// --- adapter --------------------------------------------------------------------------------------

function toRecords(input: TranscriptInput, warnings: string[]): EvidenceRecord[] {
  let text = input.text ?? ''
  if (text.length > EVIDENCE_LIMITS.transcriptChars) {
    warnings.push(`Transcript ${input.name ?? input.id}: only the first ${EVIDENCE_LIMITS.transcriptChars} characters were read`)
    text = text.slice(0, EVIDENCE_LIMITS.transcriptChars)
  }
  const { format, messages } = parseTranscript(text)
  if (!messages.length) warnings.push(`Transcript ${input.name ?? input.id}: no messages found`)
  if (messages.length > EVIDENCE_LIMITS.sessionRecords) warnings.push(`Transcript ${input.name ?? input.id}: kept the first ${EVIDENCE_LIMITS.sessionRecords} messages, the rest was cut`)
  const base = input.importedAt ?? Date.now()
  return messages.slice(0, EVIDENCE_LIMITS.sessionRecords).map((m, index) => {
    const stated = m.at ? Date.parse(m.at) : Number.NaN
    // Without a stated time, importedAt + index keeps the messages in order.
    const at = Number.isNaN(stated) ? base + index : stated
    const meta: Record<string, unknown> = { role: m.role, format }
    if (input.name) meta.transcript = input.name
    return {
      id: `tx:${input.id}:${index}`,
      source: 'transcript',
      kind: 'session_message',
      at,
      ref: { kind: 'session', source: 'transcript', sessionId: input.id, at: new Date(at).toISOString(), index },
      title: oneLine(m.text),
      text: m.text.length > EVIDENCE_LIMITS.text ? m.text.slice(0, EVIDENCE_LIMITS.text - 1) + '…' : m.text,
      meta
    }
  })
}

async function collect(inputs: TranscriptInput[]): Promise<Collected> {
  const warnings: string[] = []
  const records = inputs.flatMap(input => toRecords(input, warnings))
  return { records, links: [], warnings }
}

export const transcriptAdapter: Adapter<TranscriptInput[]> = { source: 'transcript', collect }
