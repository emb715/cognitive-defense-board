import { claudeCodeAdapter } from './claude-code.ts'
import type { Adapters } from './collect.ts'
import { gitAdapter } from './git.ts'
import { githubAdapter } from './github.ts'
import { transcriptAdapter } from './transcript.ts'

/** The real sources. Tests pass their own. */
export const defaultAdapters: Adapters = {
  git: gitAdapter,
  github: githubAdapter,
  claudeCode: claudeCodeAdapter,
  transcript: transcriptAdapter
}
