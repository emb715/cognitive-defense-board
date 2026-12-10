import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Every test process gets its own data folder, so tests never read or write ~/.cognitive-defense
// (boards, snapshots) while a real board server may be using it.
process.env.CDB_HOME = mkdtempSync(join(tmpdir(), 'cdb-test-home-'))
