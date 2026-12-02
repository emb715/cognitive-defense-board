import assert from 'node:assert/strict'
import { test } from 'node:test'
import { check } from './commit-msg.mjs'

const ok = message => assert.deepEqual(check(message), [], message)
const fails = (message, pattern) => assert.ok(check(message).some(p => pattern.test(p)), `${JSON.stringify(message)} should fail with ${pattern}`)

test('accepts conventional subjects, with or without scope, body and breaking mark', () => {
  ok('feat(core): add the git adapter')
  ok('fix: keep redo working after undo')
  ok('refactor(store)!: replay snapshots by content\n\nUndo stamps a new revision on what it restores.')
  ok('docs: describe commit conventions\n\n# Please enter the commit message\n# Lines starting with # are ignored')
})

test('lets messages git writes itself through', () => {
  ok('Merge branch \'m2\' into main')
  ok('Revert "feat(web): add pen"\n\nThis reverts commit abc.')
  ok('fixup! feat(core): add the git adapter')
})

test('refuses attribution, wherever it appears', () => {
  fails('feat(core): add x\n\nCo-Authored-By: Someone <a@b.c>', /Co-Authored-By/)
  fails('feat(core): add x\n\nco-authored-by: Someone <a@b.c>', /Co-Authored-By/)
  fails('feat(core): add x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)', /Generated with Claude Code/)
  fails('Merge branch x\n\nCo-Authored-By: Someone <a@b.c>', /Co-Authored-By/)
  fails('feat(core): add x\n\nGenerated with Claude Code', /Generated with Claude Code/)
})

test('a body may talk about attribution without carrying it', () => {
  ok('chore(repo): add a hook\n\nThe hook refuses "Generated with Claude Code" footers and Co-Authored-By trailers.')
})

test('refuses malformed subjects', () => {
  fails('Add board store', /type\(scope\): summary/)
  fails('feature(core): add x', /unknown type/)
  fails('feat(backend): add x', /unknown scope/)
  fails('feat(core): Add x', /lower case/)
  fails('feat(core): add x.', /full stop/)
  fails(`feat(core): ${'x'.repeat(80)}`, /72 characters/)
  fails('feat(core): add x\nno blank line', /blank line/)
  fails('', /empty/)
})

test('ignores everything below the scissors line', () => {
  ok('feat(web): add pen\n# ------------------------ >8 ------------------------\nCo-Authored-By: diff context <a@b.c>')
})
