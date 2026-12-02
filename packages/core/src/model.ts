import { query } from '@anthropic-ai/claude-agent-sdk'

export type CompleteRequest = {
  system: string
  prompt: string
  /** Planning calls (layout, grouping, briefs) run with no tools. */
  role: 'planning'
  timeoutMs?: number
  signal?: AbortSignal
}

/** Everything that reaches a model goes through one of these, and only when the person asks. */
export interface ModelRunner {
  complete(request: CompleteRequest): Promise<string>
}

export class ModelError extends Error {}

/**
 * A tool-less completion through the Claude Agent SDK, which runs on the person's own Claude Code
 * sign-in. Isolated from their settings and CLAUDE.md, and never saved as a session: the board's
 * own calls must not show up in ~/.claude/projects, which the session adapter reads.
 */
export class AgentSdkRunner implements ModelRunner {
  private readonly model: string | undefined

  constructor(model = process.env.CDB_PLANNING_MODEL) {
    this.model = model || undefined
  }

  async complete(request: CompleteRequest): Promise<string> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), request.timeoutMs ?? 120_000)
    request.signal?.addEventListener('abort', () => abort.abort(), { once: true })
    try {
      const run = query({
        prompt: request.prompt,
        options: {
          systemPrompt: request.system,
          tools: [],
          allowedTools: [],
          settingSources: [],
          persistSession: false,
          maxTurns: 1,
          abortController: abort,
          ...(this.model ? { model: this.model } : {})
        }
      })
      for await (const message of run) {
        if (message.type === 'result') {
          if (message.subtype === 'success') return message.result
          throw new ModelError(`the model run ended with ${message.subtype}`)
        }
      }
      throw new ModelError('the model run ended without an answer')
    } catch (error) {
      if (abort.signal.aborted) throw new ModelError('the model run was stopped (time limit or cancelled)')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

/** The first JSON object in a reply, tolerating a fenced block or a sentence around it. */
export function extractJson(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(reply)
  const body = fenced ? fenced[1]! : reply
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new ModelError('the reply held no JSON object')
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    throw new ModelError('the reply held malformed JSON')
  }
}
