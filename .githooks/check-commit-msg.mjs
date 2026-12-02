import { readFileSync } from 'node:fs'
import { check } from '../scripts/commit-msg.mjs'

const file = process.argv[2]
const problems = check(readFileSync(file, 'utf8'))
if (problems.length > 0) {
  console.error('Commit message does not follow docs/commits.md:')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error('Your message is kept in .git/COMMIT_EDITMSG; fix it and commit again.')
  process.exit(1)
}
