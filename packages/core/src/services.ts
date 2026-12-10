import type { DatabaseSync } from 'node:sqlite'
import { Jobs } from './agents/jobs.ts'
import type { AgentRequest, AgentResult, AgentRunner } from './agents/runner.ts'
import { CommentStore } from './comments.ts'
import { openDb } from './db.ts'
import { DefenseStore } from './defense/defense.ts'
import { defaultAdapters } from './evidence/adapters.ts'
import type { Adapters } from './evidence/collect.ts'
import { EvidenceStore } from './evidence/store.ts'
import type { CommandRunner } from './evidence/types.ts'
import type { CompleteRequest, ModelRunner } from './model.ts'
import { BoardStore } from './store.ts'

/** Everything the HTTP and MCP layers need, built once per process. Tests pass their own parts. */
export type Services = {
  db: DatabaseSync
  boards: BoardStore
  comments: CommentStore
  evidence: EvidenceStore
  defense: DefenseStore
  model: ModelRunner
  agents: AgentRunner
  adapters: Adapters
  jobs: Jobs
  run?: CommandRunner
  projectsDir?: string
  /** The home folder to look for clones under; tests pass a fake one. */
  home?: string
}

/** Bump the shared clock so every open page and process notices a change. */
export const bump = (db: DatabaseSync) => db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()

/**
 * The default runners load the Claude Agent SDK only on their first run, so a process that never
 * asks for a model (the MCP server, the Desktop extension bundle) never loads it. The model names
 * are read from the environment when the services are built, as the eager runners did.
 */
class LazyModelRunner implements ModelRunner {
  private readonly model = process.env.CDB_PLANNING_MODEL
  private runner?: Promise<ModelRunner>

  async complete(request: CompleteRequest): Promise<string> {
    this.runner ??= import('./model.ts').then(m => new m.AgentSdkRunner(this.model))
    return (await this.runner).complete(request)
  }
}

class LazyAgentRunner implements AgentRunner {
  private readonly model = process.env.CDB_AGENT_MODEL
  private runner?: Promise<AgentRunner>

  async run(request: AgentRequest): Promise<AgentResult> {
    this.runner ??= import('./agents/runner.ts').then(m => new m.SdkAgentRunner(this.model))
    return (await this.runner).run(request)
  }
}

export function createServices(overrides: Partial<Services> = {}): Services {
  const db = overrides.db ?? overrides.boards?.db ?? openDb()
  const boards = overrides.boards ?? new BoardStore(db)
  return {
    db,
    boards,
    comments: overrides.comments ?? new CommentStore(db),
    evidence: overrides.evidence ?? new EvidenceStore(db),
    defense: overrides.defense ?? new DefenseStore(db),
    model: overrides.model ?? new LazyModelRunner(),
    agents: overrides.agents ?? new LazyAgentRunner(),
    adapters: overrides.adapters ?? defaultAdapters,
    jobs: overrides.jobs ?? new Jobs(() => bump(db)),
    run: overrides.run,
    projectsDir: overrides.projectsDir,
    // Where to look for repositories to offer: your home folder, unless CDB_REPO_HOME names another.
    home: overrides.home ?? (process.env.CDB_REPO_HOME || undefined)
  }
}
