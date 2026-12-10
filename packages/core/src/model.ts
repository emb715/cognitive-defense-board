import { query } from '@anthropic-ai/claude-agent-sdk'
import { ModelError, type CompleteRequest, type ModelRunner } from './model-io.ts'

export { extractJson, ModelError, type CompleteRequest, type ModelRunner } from './model-io.ts'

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
    if (request.signal?.aborted) throw new ModelError('the model run was stopped before it started')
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
          if (message.subtype === 'success') return checkReply(message.result)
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

/**
 * The SDK can report a failed sign-in or API error as a "successful" one-line reply. Say what
 * happened instead of letting it fail later as "no JSON".
 */
export function checkReply(reply: string): string {
  const text = reply.trim()
  if (text.length < 400 && !text.includes('{')) {
    if (/failed to authenticate|oauth|not logged in|please run \/login|invalid api key|401/i.test(text)) {
      throw new ModelError(`Claude sign-in failed: "${text.slice(0, 160)}". Sign in again (run \`claude\` in a terminal, then /login) and retry.`)
    }
    if (/^api error|rate limit|overloaded|usage limit|credit balance/i.test(text)) throw new ModelError(`The model service refused the call: "${text.slice(0, 160)}". Retry later.`)
  }
  return reply
}
