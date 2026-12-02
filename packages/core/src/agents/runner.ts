import { realpathSync } from 'node:fs'
import { isAbsolute, resolve, sep } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'

/** The limits every agent runs under, like Hermes: time, tool calls, and at most three at once. */
export const AGENT_LIMITS = { maxMs: 240_000, maxToolCalls: 24, concurrency: 3 } as const

/** Read-only tools. File tools only when there is a folder to read; nothing that writes or runs. */
export const READ_TOOLS = ['Read', 'Grep', 'Glob'] as const
export const WEB_TOOLS = ['WebSearch', 'WebFetch'] as const

export type AgentRequest = {
  system: string
  prompt: string
  /** The folder the agent may read (a change's repo). Without one it gets web tools only. */
  cwd?: string
  maxMs?: number
  maxToolCalls?: number
  signal?: AbortSignal
  onActivity?: (activity: { tool: string; detail: string; calls: number }) => void
}

export type AgentResult = { text: string; toolCalls: number; tools: string[]; sources: string[] }

export interface AgentRunner {
  run(request: AgentRequest): Promise<AgentResult>
}

export class AgentStopped extends Error {}

/** At most `limit` callers inside at once; the rest wait their turn. */
export class Semaphore {
  private active = 0
  private readonly waiting: Array<() => void> = []
  private readonly limit: number
  constructor(limit: number) {
    this.limit = limit
  }
  async use<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', stop)
          resolve()
        }
        const stop = () => {
          const at = this.waiting.indexOf(go)
          if (at >= 0) this.waiting.splice(at, 1)
          reject(new AgentStopped('stopped before it started'))
        }
        signal?.addEventListener('abort', stop, { once: true })
        this.waiting.push(go)
      })
    }
    this.active += 1
    try {
      return await work()
    } finally {
      this.active -= 1
      this.waiting.shift()?.()
    }
  }
  get running(): number {
    return this.active
  }
}

/** How far past the limit a run may go before it is cut off: room to finish the answer after "answer now". */
const HARD_STOP_MARGIN = 6

/** The real path, or the resolved one when it doesn't exist yet. */
function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * Whether a file tool's target stays inside the agent's folder. Board text is untrusted, so an
 * agent may be steered toward ~/.ssh or the board's own database; reads end at its folder.
 */
export function insideFolder(tool: string, input: Record<string, unknown>, cwd: string | undefined): boolean {
  if (!READ_TOOLS.includes(tool as (typeof READ_TOOLS)[number])) return true
  if (!cwd) return false
  const root = real(cwd)
  const targets = [input.file_path, input.path, input.notebook_path].filter((v): v is string => typeof v === 'string' && v.length > 0)
  if (typeof input.pattern === 'string' && tool === 'Glob' && (isAbsolute(input.pattern) || input.pattern.includes('..'))) targets.push(input.pattern.replace(/[*?[{].*$/, '') || '/')
  return targets.every(t => {
    const full = real(isAbsolute(t) ? t : resolve(root, t))
    return full === root || full.startsWith(root + sep)
  })
}

const detailOf = (input: Record<string, unknown>) =>
  String(input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? '').slice(0, 120)

/**
 * A headless Claude Code agent on the person's own sign-in. It can only read: the tool set holds
 * nothing else, unapproved tools are refused without asking, and a gate counts every call. Its
 * session is never saved, so it never shows up among the transcripts the board reads.
 */
export class SdkAgentRunner implements AgentRunner {
  private readonly gate = new Semaphore(AGENT_LIMITS.concurrency)
  private readonly model: string | undefined

  constructor(model = process.env.CDB_AGENT_MODEL) {
    this.model = model || undefined
  }

  get running(): number {
    return this.gate.running
  }

  run(request: AgentRequest): Promise<AgentResult> {
    return this.gate.use(() => this.once(request), request.signal)
  }

  private async once(request: AgentRequest): Promise<AgentResult> {
    if (request.signal?.aborted) throw new AgentStopped('Stopped: you stopped it.')
    const allowed: string[] = [...WEB_TOOLS, ...(request.cwd ? READ_TOOLS : [])]
    const maxCalls = request.maxToolCalls ?? AGENT_LIMITS.maxToolCalls
    const abort = new AbortController()
    let stoppedFor = ''
    const stop = (why: string) => {
      stoppedFor ||= why
      abort.abort()
    }
    const timer = setTimeout(() => stop(`it ran out of time (${Math.round((request.maxMs ?? AGENT_LIMITS.maxMs) / 1000)} s)`), request.maxMs ?? AGENT_LIMITS.maxMs)
    request.signal?.addEventListener('abort', () => stop('you stopped it'), { once: true })
    let calls = 0
    let gated = 0
    const used = new Set<string>()
    const sources = new Set<string>()
    try {
      const run = query({
        prompt: request.prompt,
        options: {
          systemPrompt: request.system,
          // Only these tools exist for this agent; the gate below refuses anything else as a backstop.
          tools: allowed,
          permissionMode: 'default',
          settingSources: [],
          persistSession: false,
          abortController: abort,
          ...(request.cwd ? { cwd: request.cwd } : {}),
          ...(this.model ? { model: this.model } : {}),
          // Every tool call passes this hook, approved or not; if the hook fails, the call is blocked.
          hooks: {
            PreToolUse: [
              {
                onFailure: 'block',
                hooks: [
                  async input => {
                    if (input.hook_event_name !== 'PreToolUse') return {}
                    const tool = input.tool_name
                    const args = (input.tool_input ?? {}) as Record<string, unknown>
                    const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } })
                    if (!allowed.includes(tool)) return deny(`${tool} is not allowed here: this agent only reads.`)
                    if (!insideFolder(tool, args, request.cwd)) return deny('That path is outside the folder you may read. Stay inside it.')
                    gated += 1
                    if (gated > maxCalls) return deny(`Tool-call budget (${maxCalls}) reached. Answer now with what you have.`)
                    return {}
                  }
                ]
              }
            ]
          },
          canUseTool: async (tool, input) => {
            if (!allowed.includes(tool)) return { behavior: 'deny', message: `${tool} is not allowed here: this agent only reads.` }
            if (!insideFolder(tool, input, request.cwd)) return { behavior: 'deny', message: 'That path is outside the folder you may read.' }
            return { behavior: 'allow', updatedInput: input }
          }
        }
      })
      for await (const message of run) {
        // Count calls from the stream itself: pre-approved and read-only tools may never reach the gate.
        if (message.type === 'assistant') {
          for (const block of message.message.content) {
            if (block.type !== 'tool_use') continue
            calls += 1
            used.add(block.name)
            const input = (block.input ?? {}) as Record<string, unknown>
            if (typeof input.url === 'string' && /^https:\/\//.test(input.url)) sources.add(input.url)
            request.onActivity?.({ tool: block.name, detail: detailOf(input), calls })
            // The hook denies past the limit so the agent can still answer; this only cuts off a runaway.
            if (calls > maxCalls + HARD_STOP_MARGIN) stop(`it kept calling tools past its ${maxCalls}-call limit`)
          }
        }
        if (message.type === 'result') {
          if (message.subtype === 'success') return { text: message.result, toolCalls: calls, tools: [...used], sources: [...sources] }
          throw new AgentStopped(`the agent ended with ${message.subtype}`)
        }
      }
      throw new AgentStopped('the agent ended without an answer')
    } catch (error) {
      if (abort.signal.aborted) throw new AgentStopped(`Stopped: ${stoppedFor || 'cancelled'}.`)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}
