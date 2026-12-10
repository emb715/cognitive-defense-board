import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { answerKey } from '../src/defense/answers.ts'
import { toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore, makeQuestions } from '../src/defense/defense.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { anchorSequences, findLine } from '../src/whathappened/anchors.ts'
import { buildWhatHappened } from '../src/whathappened/build.ts'
import { normalizeFindings } from '../src/whathappened/findings.ts'
import { buildPack } from '../src/whathappened/pack.ts'
import { freshStore } from './helpers.ts'

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).toString().trim()

/** A repo whose checkout is behind the change: the snapshot must be read, not the working tree. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'cdb-seq-'))
  git(dir, 'init', '-q', '-b', 'main')
  mkdirSync(join(dir, 'server/host'), { recursive: true })
  writeFileSync(join(dir, 'server/host/quests.rs'), 'fn old() {}\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'first')
  const first = git(dir, 'rev-parse', 'HEAD')
  mkdirSync(join(dir, 'server/core'), { recursive: true })
  writeFileSync(join(dir, 'server/core/rules.rs'), 'pub fn finish_global_quest(u: &User) -> bool {\n  true\n}\npub fn shared() {}\n')
  writeFileSync(join(dir, 'server/core/other.rs'), 'pub fn shared() {}\n')
  writeFileSync(
    join(dir, 'server/host/quests.rs'),
    ['// hand-ins', 'pub fn finish_quest(user: &User) {', '    let ok = rules::finish_global_quest(user);', '    broadcast(ok);', '}', '', 'fn broadcast(ok: bool) {}', ''].join('\n')
  )
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'second')
  const sha = git(dir, 'rev-parse', 'HEAD')
  git(dir, 'checkout', '-q', first)
  return { dir, sha }
}

describe('finding the line a step points at', () => {
  const text = ['// broadcast is called below', 'fn broadcast(ok: bool) {}', 'fn finish() {', '  broadcast(true)', '}']
  test('a definition wins without a hint; the use nearest the hint wins with one', () => {
    assert.equal(findLine(text, 'broadcast'), 2)
    assert.equal(findLine(text, 'host::broadcast()', 4), 4)
  })
  test('comments are not call sites; an unknown symbol falls back to a real line', () => {
    assert.equal(findLine(['// finish here', 'x'], 'finish'), undefined)
    assert.equal(findLine(text, 'nowhere', 3), 3)
    assert.equal(findLine(text, undefined, 99), undefined, 'a line past the end is not a line')
    assert.equal(findLine(['a', '', 'b'], undefined, 2), undefined, 'an empty line is not a call site')
  })
})

describe('sequences and the decision log', () => {
  function setup() {
    const { dir, sha } = repo()
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const defense = new DefenseStore(store.db)
    const change = evidence.createChange('Hand-ins', { repo: dir, since: '2026-01-01' })
    const records: EvidenceRecord[] = [
      { id: `git:commit:${sha}`, source: 'git', kind: 'commit', at: 5, ref: { kind: 'commit', repo: dir, sha }, title: 'second', text: '', meta: { sha } },
      { id: 'u1', source: 'claude-code', kind: 'session_message', at: 1, ref: { kind: 'session', source: 'claude-code', sessionId: 's', at: '2026-11-30T10:00:00Z' }, title: 'Port hand-ins', text: 'Port the global quest hand-ins. Keep v0 messages.', meta: { role: 'user' } }
    ]
    evidence.saveCollected(change.id, [{ records, links: [], warnings: [] }])
    const findings = {
      summary: 'Hand-ins run server-side.',
      overview: { summary: 'host calls rules', parts: [{ name: 'Host', does: 'handles packets', evidence: [] }, { name: 'Rules', does: 'decide', evidence: [] }], flows: [{ from: 'Host', to: 'Rules', carries: 'hand-in', evidence: [] }] },
      sequences: [
        {
          title: 'A player hands in a global quest',
          trigger: 'the hand-in packet arrives',
          steps: [
            { from: 'Client', to: 'Host', label: 'finish_quest(user)', path: 'server/host/quests.rs', symbol: 'finish_quest', evidence: [] },
            { from: 'Host', to: 'Rules', label: 'finish_global_quest', path: 'server/host/quests.rs', symbol: 'rules::finish_global_quest', line: 2, evidence: [] },
            { from: 'Host', to: 'Client', label: 'broadcast', style: 'return', path: 'server/host/missing.rs', symbol: 'notify_everyone', evidence: [] }
          ]
        }
      ],
      requirements: [{ id: 'R7', text: 'Port the global quest hand-ins', by: 'person', evidence: ['E1'] }, { id: 'R8', text: 'Keep v0 messages', by: 'person', evidence: [] }],
      decisions: [
        { title: 'Rules decide hand-ins', decided: 'host asks the rules', alternatives: ['checks in the host'], why: 'testable', tradeoffs: [], owner: 'person', serves: ['R7', 'R99'], evidence: [] },
        { title: 'Broadcast every hand-in', decided: 'always broadcast', alternatives: [], why: 'v0 did', tradeoffs: [], owner: 'agent', serves: [], evidence: [] }
      ]
    }
    return { store, evidence, defense, change, findings, dir, sha }
  }

  test('diagram cards are sized to their drawing and sit in a row of their own', async () => {
    const { store, evidence, change, findings } = setup()
    const { buildWhatHappened } = await import('../src/whathappened/build.ts')
    const { layoutSequence } = await import('../src/diagrams.ts')
    const { board } = await buildWhatHappened({ boards: store, evidence, home: mkdtempSync(join(tmpdir(), 'cdb-home-')) }, change.id, { findings })
    const cards = board.items.filter(i => i.kind === 'card')
    const seq = cards.find(c => c.kind === 'card' && c.role === 'sequence')!
    const drawn = layoutSequence([{ n: 1, from: 'Client', to: 'Host', label: '' }, { n: 2, from: 'Host', to: 'Rules', label: '' }, { n: 3, from: 'Host', to: 'Client', label: '' }])
    assert.ok(seq.kind === 'card' && seq.w >= drawn.width && seq.h >= drawn.height, 'big enough to draw the lifelines at their own scale')
    const lead = cards.find(c => c.kind === 'card' && c.title === 'How it works')!
    const parts = cards.filter(c => c.kind === 'card' && c.role === 'overview' && c !== lead)
    assert.ok(lead.kind === 'card' && parts.every(p => p.kind === 'card' && p.y >= lead.y + lead.h), 'the parts sit under the diagram, not beside it')
  })

  test('a lifecycle transition is anchored to the line that makes the move, like a step', async () => {
    const { store, evidence, defense, change, findings, sha } = setup()
    const lifecycle = {
      name: 'A hand-in',
      states: ['open', 'checked', 'done'],
      initial: 'open',
      final: ['done'],
      transitions: [
        { from: 'open', to: 'checked', trigger: 'finish_quest', path: 'server/host/quests.rs', symbol: 'finish_quest', evidence: [] },
        { from: 'checked', to: 'done', trigger: 'rules agree', path: 'server/host/nowhere.rs', symbol: 'nowhere_at_all', evidence: [] }
      ]
    }
    const { board } = await buildWhatHappened({ boards: store, evidence, home: mkdtempSync(join(tmpdir(), 'cdb-home-')) }, change.id, { findings: { ...findings, states: [lifecycle] } })
    const card = board.items.find(i => i.kind === 'card' && i.role === 'lifecycle')!
    assert.ok(card.kind === 'card')
    assert.match(card.body, /^open → checked: finish_quest \(server\/host\/quests\.rs:2\)$/m)
    assert.match(card.body, /^checked → done: rules agree \(server\/host\/nowhere\.rs, line not found\)$/m)
    const id = `code:${sha.slice(0, 12)}:server/host/quests.rs:2`
    assert.ok(card.evidence?.includes(id), 'the card cites the real line')
    const key = answerKey(evidence, defense, evidence.change(change.id), board)
    assert.equal(key.lifecycles[0]!.transitions[0]!.code?.id, id)
    assert.match(toBriefHtml(key), /pub fn finish_quest/)
  })

  test('requirement ids are renumbered and decisions keep only the ones that exist', () => {
    const { findings } = setup()
    const pack = buildPack([{ id: 'u1', source: 'claude-code', kind: 'session_message', at: 1, ref: { kind: 'session', source: 'claude-code', sessionId: 's', at: '' }, title: 'x', text: 'x', meta: { role: 'user' } }])
    const f = normalizeFindings(findings, pack, [])
    assert.deepEqual(f.requirements.map(q => q.id), ['R1', 'R2'])
    assert.deepEqual(f.decisions[0]!.serves, ['R1'], 'R7 became R1, R99 was never given')
    assert.equal(f.sequences[0]!.steps.length, 3)
    assert.equal(f.sequences[0]!.steps[2]!.style, 'return')
  })

  test('steps are anchored to the real line in the code at the change\'s last commit, not the checkout', async () => {
    const { evidence, change, findings, dir } = setup()
    const pack = buildPack(evidence.timeline(change.id).records)
    const f = normalizeFindings(findings, pack, [])
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const [seq] = await anchorSequences(evidence, change, evidence.timeline(change.id).records, f.sequences, home)
    assert.deepEqual(seq!.steps.map(s => [s.anchored, s.line]), [[true, 2], [true, 3], [false, undefined]])
    const code = evidence.timeline(change.id, { kinds: ['code'] }).records
    assert.deepEqual(code.map(r => r.text), ['pub fn finish_quest(user: &User) {', 'let ok = rules::finish_global_quest(user);'])
    assert.ok(seq!.steps[0]!.evidence[0]!.startsWith('code:'))
    assert.equal(git(dir, 'status', '--porcelain'), '', 'the checkout was not touched')
  })

  test('the board, the drill, the answer key and the brief all carry them', async () => {
    const { store, evidence, defense, change, findings } = setup()
    const home = mkdtempSync(join(tmpdir(), 'cdb-home-'))
    const { board } = await buildWhatHappened({ boards: store, evidence, home }, change.id, { findings })
    const cards = board.items.filter(i => i.kind === 'card')
    const seq = cards.find(c => c.kind === 'card' && c.role === 'sequence')!
    assert.ok(seq.kind === 'card')
    assert.match(seq.body, /^Starts when: the hand-in packet arrives\n1\. Client → Host: finish_quest\(user\) \(server\/host\/quests\.rs:2\)/)
    assert.match(seq.body, /3\. Host → Client: broadcast \(server\/host\/missing\.rs, line not found\)/)
    assert.equal(cards.filter(c => c.kind === 'card' && c.role === 'requirement').length, 2)
    const lonely = cards.find(c => c.kind === 'card' && c.title === 'Broadcast every hand-in')!
    assert.ok(lonely.kind === 'card' && /Serves: nothing that was asked for\. The agent decided this on its own\./.test(lonely.body))

    const walk = makeQuestions(board, 50).find(q => q.kind === 'data_flow' && q.card === seq.id)!
    assert.match(walk.prompt, /^Walk me through "A player hands in a global quest"/)

    const key = answerKey(evidence, defense, evidence.change(change.id), board)
    assert.deepEqual(key.sequences[0]!.steps.map(s => [s.n, s.path, s.line, Boolean(s.code)]), [[1, 'server/host/quests.rs', 2, true], [2, 'server/host/quests.rs', 3, true], [3, 'server/host/missing.rs', undefined, false]])
    assert.deepEqual(key.requirements.map(q => [q.id, q.decisions]), [['R1', ['Rules decide hand-ins']], ['R2', []]])
    assert.deepEqual(key.unasked, ['Broadcast every hand-in'])

    const html = toBriefHtml(key)
    assert.match(html, /<svg class="sequence"/)
    assert.match(html, /<code class="line">let ok = rules::finish_global_quest\(user\);<\/code>/)
    assert.match(html, /line not found/)
    assert.match(html, /Decided on the agent's own initiative/)
    assert.match(html, /Serves nothing that was asked for/)
    const md = toBriefMarkdown(key)
    assert.match(md, /\*\*R1\*\* \(You asked\): Port the global quest hand-ins → Rules decide hand-ins/)
    assert.match(md, /1\. Client → Host: finish_quest\(user\) \(`[0-9a-f]{7} server\/host\/quests\.rs:2`\)/)
  })
})

describe('a step that names the wrong file', () => {
  test('is anchored to the one file that defines its symbol; an ambiguous symbol stays unanchored', async () => {
    const { dir, sha } = repo()
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const change = evidence.createChange('C', { repo: dir, since: '2026-01-01' })
    const records: EvidenceRecord[] = [{ id: `git:commit:${sha}`, source: 'git', kind: 'commit', at: 5, ref: { kind: 'commit', repo: dir, sha }, title: 's', text: '', meta: { sha } }]
    evidence.saveCollected(change.id, [{ records, links: [], warnings: [] }])
    const step = (path: string, symbol: string) => ({ from: 'A', to: 'B', label: symbol, style: 'call' as const, path, symbol, evidence: [], inferred: true })
    const [seq] = await anchorSequences(evidence, change, records, [{ title: 't', trigger: '', evidence: [], inferred: true, steps: [step('server/host/nope.rs', 'rules::finish_global_quest'), step('server/host/nope.rs', 'shared')] }], mkdtempSync(join(tmpdir(), 'cdb-home-')))
    assert.deepEqual(seq!.steps.map(s => [s.anchored, s.path, s.line]), [[true, 'server/core/rules.rs', 1], [false, 'server/host/nope.rs', undefined]])
  })
})

describe('finding a step\'s line from a loosely written symbol', () => {
  test('paths, braces, legacy names ported to snake_case, and message ids', async () => {
    const { findLine, symbolCandidates } = await import('../src/whathappened/anchors.ts')
    const code = [
      'pub enum AdminCommand {',
      '    GlobalQuestDate { now: i64 },',
      '}',
      'pub const CONTRIBUTION_UPDATE: i16 = 2122;',
      'fn on_death(info: &Info) {',
      '    self.global_boss_died(info.global_quest_boss_index, n);',
      '}'
    ]
    assert.equal(findLine(code, 'AdminCommand::GlobalQuestDate { now }'), 2)
    assert.equal(findLine(code, 'MarkGlobalQuestBossAsDead via GlobalQuestBossIndex'), 6, 'the VB name is gone; its snake_case port is found')
    assert.equal(findLine(code, 'broadcast message 2122'), 4)
    assert.equal(findLine(code, 'take the objects'), undefined, 'plain prose never anchors a step')
    assert.deepEqual(symbolCandidates('spawn'), ['spawn'], 'a lone word is still a name')
  })
})

describe('anchoring a step from its label', () => {
  test('when the symbol finds nothing, the label is tried inside the named file only', async () => {
    const { dir } = repo()
    const { execFileSync } = await import('node:child_process')
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).toString().trim()
    mkdirSync(join(dir, 'server/app'), { recursive: true })
    writeFileSync(join(dir, 'server/app/main.rs'), 'fn tick() {\n    let date = AdminCommand::GlobalQuestDate {\n        now,\n    };\n}\n')
    writeFileSync(join(dir, 'server/app/other.rs'), 'pub const LOCKED: i16 = 2123;\n')
    git('add', '.')
    git('commit', '-q', '-m', 'third')
    const sha = git('rev-parse', 'HEAD')
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const change = evidence.createChange('Ticks', { repo: dir, since: '2026-01-01' })
    const records: EvidenceRecord[] = [{ id: `git:commit:${sha}`, source: 'git', kind: 'commit', at: 9, ref: { kind: 'commit', repo: dir, sha }, title: 'third', text: '', meta: { sha } }]
    evidence.saveCollected(change.id, [{ records, links: [], warnings: [] }])
    const step = (label: string, path: string) => ({ from: 'Loop', to: 'Host', label, style: 'call' as const, path, symbol: 'journal_input', evidence: [], inferred: true })
    const [seq] = await anchorSequences(evidence, change, records, [{ title: 'Tick', trigger: '', evidence: [], inferred: false, steps: [step('AdminCommand::GlobalQuestDate { now } through the journal', 'server/app/main.rs'), step('message 2123 when blocked', 'server/app/main.rs')] }], mkdtempSync(join(tmpdir(), 'cdb-home-')))
    assert.deepEqual(seq!.steps.map(s => [s.anchored, s.path, s.line]), [[true, 'server/app/main.rs', 2], [false, 'server/app/main.rs', undefined]], 'the message id lives in another file, which the label never reaches')
  })
})
