/**
 * Pasted or exported chat transcripts as evidence: one record per message.
 *
 * `parseTranscript` recognises, in order: a Claude.ai export (JSON with `chat_messages`), a ChatGPT
 * export (`conversations.json`, nodes under `mapping`), generic JSON messages ({role, content}),
 * Claude Code JSONL, a Claude Code terminal paste ("> " prompts, "⏺" replies, "⎿" tool output),
 * text with speaker labels ("User:", "**Claude:**", "## Assistant", "You said:"), and as a last
 * resort the whole text as one message whose speaker is unknown.
 *
 * Record meta: session_message { role: 'user' | 'assistant' | 'system' | 'tool' | 'unknown', format,
 * transcript?, speaker?: 'unknown' }
 */

import { assistantTexts, oneLine, userPrompt } from './claude-code.ts'
import type { SessionLine } from './claude-code.ts'
import type { Adapter, Collected, EvidenceRecord } from './types.ts'
import { EVIDENCE_LIMITS } from './types.ts'

export type TranscriptMessage = { role: 'user' | 'assistant' | 'system' | 'tool' | 'unknown'; text: string; at?: string }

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
    // An empty conversation says nothing; it gets no heading either.
    if (!chat.length) continue
    if (conversations.length > 1) {
      const name = str(conv.name) || '(untitled conversation)'
      messages.push({ role: 'system', text: `Conversation: ${name}`, at: str(conv.created_at) ?? timeOf(chat[0]!) })
    }
    for (const m of chat) {
      const text = claudeAiText(m)
      if (text) messages.push({ role: mapRole(str(m.sender) ?? 'assistant'), text, at: timeOf(m) })
    }
  }
  return { format: 'claude-ai-export', messages }
}

/** Text blocks first (`text` can hold a placeholder), then `text`, then each attachment's extracted text. */
function claudeAiText(m: Obj): string {
  const paragraphs = [contentText(m.content) || str(m.text)?.trim() || '']
  for (const a of Array.isArray(m.attachments) ? m.attachments.filter(isObj) : []) {
    const extracted = str(a.extracted_content)?.trim()
    if (extracted) paragraphs.push(`Attachment ${str(a.file_name) || '(unnamed)'}:\n${extracted}`)
  }
  return paragraphs.filter(Boolean).join('\n\n')
}

// --- (1b) ChatGPT export --------------------------------------------------------------------------

const isChatGptConversation = (v: unknown): v is Obj => isObj(v) && isObj(v.mapping)

const HIDDEN_CONTENT = new Set(['user_editable_context', 'model_editable_context'])

/** The messages on the conversation's current path: from `current_node` up to the root, then reversed. */
function chatGptPath(conv: Obj): Obj[] {
  const mapping = conv.mapping as Obj
  let id = str(conv.current_node)
  if (!id || !isObj(mapping[id])) {
    // No current node: take the last leaf.
    const leaves = Object.keys(mapping).filter(k => {
      const node = mapping[k]
      return isObj(node) && !(Array.isArray(node.children) && node.children.length)
    })
    id = leaves.at(-1)
  }
  const path: Obj[] = []
  const seen = new Set<string>()
  while (id && !seen.has(id) && isObj(mapping[id])) {
    seen.add(id)
    const node = mapping[id] as Obj
    path.push(node)
    id = str(node.parent)
  }
  return path.reverse()
}

function chatGptMessage(node: Obj): TranscriptMessage | undefined {
  const message = node.message
  if (!isObj(message)) return undefined
  const role = isObj(message.author) ? str(message.author.role) : undefined
  if (role !== 'user' && role !== 'assistant' && role !== 'tool') return undefined
  if (isObj(message.metadata) && message.metadata.is_visually_hidden_from_conversation) return undefined
  const content = isObj(message.content) ? message.content : {}
  if (HIDDEN_CONTENT.has(str(content.content_type) ?? '')) return undefined
  const parts = Array.isArray(content.parts) ? content.parts.filter((p): p is string => typeof p === 'string') : []
  const text = (parts.join('\n') || str(content.text) || '').trim()
  if (!text) return undefined
  const time = typeof message.create_time === 'number' ? new Date(message.create_time * 1000).toISOString() : undefined
  return { role, text, at: time }
}

function chatGpt(json: unknown): Parsed | undefined {
  const conversations = Array.isArray(json) && json.length && json.every(isChatGptConversation) ? json : isChatGptConversation(json) ? [json] : undefined
  if (!conversations) return undefined
  const messages: TranscriptMessage[] = []
  for (const conv of conversations) {
    const said = chatGptPath(conv).flatMap(node => chatGptMessage(node) ?? [])
    if (!said.length) continue
    if (conversations.length > 1) {
      const at = typeof conv.create_time === 'number' ? new Date(conv.create_time * 1000).toISOString() : said[0]!.at
      messages.push({ role: 'system', text: `Conversation: ${str(conv.title) || '(untitled conversation)'}`, at })
    }
    messages.push(...said)
  }
  return { format: 'chatgpt-export', messages }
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

// --- (4) Claude Code terminal paste ----------------------------------------------------------------

const UI_CHROME = /^\s*[╭╰│]|^\s*✻ Welcome to Claude Code/
const TERMINAL_MARKER = /^(\s*)(> |>$|⏺ |⏺$|⎿ |⎿$)(.*)$/

/** "> " is the person, "⏺ " the assistant, "⎿" tool output; box-drawn chrome and the banner are dropped. */
function claudeCodeTerminal(text: string): Parsed | undefined {
  const lines = text.split(/\r?\n/)
  // A "⏺" reply is what sets a terminal paste apart from a Markdown quote.
  if (!lines.some(l => /^⏺(\s|$)/.test(l))) return undefined
  const messages: TranscriptMessage[] = []
  let role: TranscriptMessage['role'] = 'system'
  let indent = 0
  let buffer: string[] = []
  const flush = () => {
    const body = buffer.join('\n').trim()
    if (body) messages.push({ role, text: body })
    buffer = []
  }
  for (const line of lines) {
    if (UI_CHROME.test(line)) continue
    const m = TERMINAL_MARKER.exec(line)
    if (m && (m[1] === '' || m[2]!.startsWith('⎿'))) {
      flush()
      const marker = m[2]!.trim()
      role = marker === '>' ? 'user' : marker === '⏺' ? 'assistant' : 'tool'
      const rest = m[3]!.trimStart()
      indent = line.length - rest.length
      buffer.push(rest)
      continue
    }
    // Continuation lines are indented to the marker's text; keep any deeper indentation.
    const lead = /^ */.exec(line)![0].length
    buffer.push(line.slice(Math.min(lead, indent)))
  }
  flush()
  return { format: 'claude-code-terminal', messages }
}

// --- (5) labelled text ----------------------------------------------------------------------------

const LABELS = 'Human|User|You|Me|Assistant|Claude|AI|ChatGPT|Model|HUMAN|USER|YOU|ME|ASSISTANT|CLAUDE|CHATGPT|MODEL'
const HEADING = new RegExp(`^#{1,6}\\s+(?:\\*\\*)?(${LABELS})(?:\\*\\*)?\\s*:?\\s*$`)
const BOLD = new RegExp(`^\\*\\*(${LABELS})(?::\\*\\*|\\*\\*\\s*:)\\s*(.*)$`)
const BOLD_ALONE = new RegExp(`^\\*\\*(${LABELS})\\*\\*\\s*$`)
const PLAIN = new RegExp(`^(${LABELS}):\\s*(.*)$`)
// Copies from the claude.ai and ChatGPT web apps head each turn with "You said:" / "ChatGPT said:".
const SAID = /^(You|User|ChatGPT|Claude) said:\s*(.*)$/i

/** A speaker label at the start of a line, and the rest of that line. */
function labelOf(line: string): { label: string; rest: string } | undefined {
  const trimmed = line.trim()
  const m = HEADING.exec(trimmed) ?? BOLD_ALONE.exec(trimmed)
  if (m) return { label: m[1]!, rest: '' }
  const n = BOLD.exec(trimmed) ?? PLAIN.exec(trimmed) ?? SAID.exec(trimmed)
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
      const parsed = claudeAi(json) ?? chatGpt(json) ?? genericJson(json)
      if (parsed) return parsed
    } else if (trimmed.startsWith('{')) {
      const parsed = claudeCodeJsonl(trimmed)
      if (parsed) return parsed
    }
  }
  // Without speaker labels nobody can tell who wrote what; saying "user" would put words in the person's mouth.
  return claudeCodeTerminal(text) ?? labelledText(text) ?? { format: 'plain-text', messages: trimmed ? [{ role: 'unknown', text: trimmed }] : [] }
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
  if (messages.some(m => m.role === 'unknown')) warnings.push(`Could not tell who said what in ${input.name ?? input.id}; its text is kept but not attributed`)
  if (messages.length > EVIDENCE_LIMITS.sessionRecords) warnings.push(`Transcript ${input.name ?? input.id}: kept the first ${EVIDENCE_LIMITS.sessionRecords} messages, the rest was cut`)
  const base = input.importedAt ?? Date.now()
  return messages.slice(0, EVIDENCE_LIMITS.sessionRecords).map((m, index) => {
    const stated = m.at ? Date.parse(m.at) : Number.NaN
    // Without a stated time, importedAt + index keeps the messages in order.
    const at = Number.isNaN(stated) ? base + index : stated
    const meta: Record<string, unknown> = { role: m.role, format }
    if (input.name) meta.transcript = input.name
    if (m.role === 'unknown') meta.speaker = 'unknown'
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
