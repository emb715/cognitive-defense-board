/**
 * The model boundary's types and reply parsing, with no SDK import: the MCP server and the
 * Desktop extension bundle use these without loading the Claude Agent SDK.
 */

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

/** The first JSON object in a reply, tolerating a fenced block or a sentence around it. */
export function extractJson(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(reply)
  const body = fenced ? fenced[1]! : reply
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new ModelError(`the reply held no JSON object (it began: "${reply.trim().slice(0, 120)}")`)
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    throw new ModelError('the reply held malformed JSON')
  }
}
