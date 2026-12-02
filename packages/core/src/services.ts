import type { DatabaseSync } from 'node:sqlite'
import { Jobs } from './agents/jobs.ts'
import type { AgentRunner } from './agents/runner.ts'
import { SdkAgentRunner } from './agents/runner.ts'
import { openDb } from './db.ts'
import { DefenseStore } from './defense/defense.ts'
import { defaultAdapters } from './evidence/adapters.ts'
import type { Adapters } from './evidence/collect.ts'
import { EvidenceStore } from './evidence/store.ts'
import type { CommandRunner } from './evidence/types.ts'
import { AgentSdkRunner, type ModelRunner } from './model.ts'
import { BoardStore } from './store.ts'

/** Everything the HTTP and MCP layers need, built once per process. Tests pass their own parts. */
export type Services = {
  db: DatabaseSync
  boards: BoardStore
  evidence: EvidenceStore
  defense: DefenseStore
  model: ModelRunner
  agents: AgentRunner
  adapters: Adapters
  jobs: Jobs
  run?: CommandRunner
  projectsDir?: string
}

/** Bump the shared clock so every open page and process notices a change. */
export const bump = (db: DatabaseSync) => db.prepare(`update meta set value = cast(value as integer) + 1 where key = 'clock'`).run()

export function createServices(overrides: Partial<Services> = {}): Services {
  const db = overrides.db ?? overrides.boards?.db ?? openDb()
  const boards = overrides.boards ?? new BoardStore(db)
  return {
    db,
    boards,
    evidence: overrides.evidence ?? new EvidenceStore(db),
    defense: overrides.defense ?? new DefenseStore(db),
    model: overrides.model ?? new AgentSdkRunner(),
    agents: overrides.agents ?? new SdkAgentRunner(),
    adapters: overrides.adapters ?? defaultAdapters,
    jobs: overrides.jobs ?? new Jobs(() => bump(db)),
    run: overrides.run,
    projectsDir: overrides.projectsDir
  }
}
