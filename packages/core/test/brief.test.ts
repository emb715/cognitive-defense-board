import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { answerKey, fieldsOf, markStudied } from '../src/defense/answers.ts'
import { diagramSvg, toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore, verdictOf } from '../src/defense/defense.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { freshStore } from './helpers.ts'

const session = (id: string, role: 'user' | 'assistant', text: string): EvidenceRecord => ({
  id,
  source: 'claude-code',
  kind: 'session_message',
  at: 1,
  ref: { kind: 'session', source: 'claude-code', sessionId: 's1', at: '2026-11-30T10:00:00Z' },
  title: text.slice(0, 40),
  text,
  meta: { role }
})

function setup() {
  const { store } = freshStore()
  const evidence = new EvidenceStore(store.db)
  const defense = new DefenseStore(store.db)
  const change = evidence.createChange('Quests <beta>', { repo: '/r/ao-next', prs: [298] })
  evidence.saveCollected(change.id, [
    {
      records: [
        session('u1', 'user', 'Use the existing table, I do not want a migration.'),
        session('a1', 'assistant', 'I will reuse global_quest_desc instead of a new table.'),
        { id: 'pr', source: 'github', kind: 'pr', at: 2, ref: { kind: 'github', url: 'https://github.com/o/r/pull/298', repo: 'o/r', number: 298 }, title: '#298', text: '', meta: {} }
      ],
      links: [],
      warnings: []
    }
  ])
  const card = (id: string, extra: Record<string, unknown>) => ({ id, kind: 'card' as const, by: 'claude' as const, x: 0, y: 0, w: 340, h: 200, title: id, body: '', ...extra })
  const board = store.createBoard({ name: 'What happened' }, [
    card('sum', { role: 'summary', title: 'In short', body: 'Global quests run server-side.', evidence: ['pr'] }),
    card('ov', { role: 'overview', title: 'How it works', body: 'The loop ticks; the rules decide.', evidence: ['pr'] }),
    card('loop', { role: 'overview', title: 'Game loop', body: 'Sends the date\nArea: server/app' }),
    card('rules', { role: 'overview', title: 'Rules', body: 'Decides starts and ends' }),
    { id: 'f1', kind: 'arrow' as const, from: 'loop', to: 'rules', label: 'GlobalQuestDate' },
    { id: 'f2', kind: 'arrow' as const, from: 'rules', to: 'loop', label: 'ack' },
    card('dec', {
      role: 'decision',
      title: 'Reuse <tables>',
      body: 'Decided: reuse global_quest_desc\nOptions: a new wars table; a JSON column\nWhy it won: no migration\nTrade-offs: inherit column names\nReason given by: you',
      evidence: ['u1', 'a1']
    }),
    card('dec2', { role: 'decision', title: 'Local time', body: 'Decided: local seconds\nOptions: no alternatives recorded\nWhy it won: v0 does\nTrade-offs: DST\nRed flag: the agent picked it. No person gave the reason; make it yours or revisit it.' }),
    card('bnd', { role: 'boundary', title: 'If a player is hostile', body: 'Can reach: hand-ins\nStopped by: quest checks\nGap: no rate limit', evidence: ['pr'] }),
    card('fail', { role: 'failure', title: 'Double spawn', body: 'Fails when: two hand-ins race\nUser sees: two bosses\nSignal: two broadcasts' }),
    card('imp', { role: 'impact', title: 'Depends on it: server/host', body: '84 places here depend on what the change touched (81 by importing a changed file).\nThrough: server.rs', evidence: ['pr'] }),
    card('study', { role: 'study', title: 'Study: server/host', body: 'Re-read', evidence: ['u1', 'pr'] })
  ])
  evidence.updateChange(change.id, { board: board.id })
  return { store, evidence, defense, change: evidence.change(change.id), board }
}

describe('the answer key', () => {
  test('reads card fields back, with whose reason each decision was', () => {
    assert.deepEqual(fieldsOf('Decided: x\nOptions: a; b\nWhy it won: c\nnot a field'), { Decided: 'x', Options: 'a; b', 'Why it won': 'c' })
    const { evidence, defense, change, board } = setup()
    const key = answerKey(evidence, defense, change, board)
    const why = key.five.find(s => s.kind === 'why_not')!
    assert.deepEqual(why.items.map(i => i.owner), ['person', 'agent'])
    assert.equal(why.items[1]!.inferred, true)
    const quotes = why.items[0]!.evidence.filter(c => c.quote)
    assert.deepEqual(quotes.map(q => q.speaker), ['you', 'Claude'], 'who said what behind the decision')
  })

  test('draws how it works from the board and carries the person\'s latest answer', () => {
    const { evidence, defense, change, board } = setup()
    const drill = defense.start(change.id, board, 5)
    const q = drill.questions.find(x => x.kind === 'why_not' && x.card === 'dec')!
    defense.record(drill.id, q.id, 'we reuse it to avoid a migration', { score: 0.8, verdict: verdictOf(0.8), covered: ['no migration'], missed: [], wrong: [], redFlags: [], feedback: 'Good.', study: [] })
    const key = answerKey(evidence, defense, change, board)
    assert.deepEqual(key.diagram!.parts.map(p => p.name), ['Game loop', 'Rules'])
    assert.equal(key.diagram!.parts[0]!.does, 'Sends the date', 'the area line is not part of what it does')
    assert.equal(key.diagram!.flows.length, 2)
    const item = key.five.find(s => s.kind === 'why_not')!.items[0]!
    assert.equal(item.latest!.answer, 'we reuse it to avoid a migration')
    assert.equal(key.five.find(s => s.kind === 'why_not')!.status, 'defended')
  })

  test('tracks what the person has re-read', () => {
    const { evidence, defense, change, board } = setup()
    assert.equal(answerKey(evidence, defense, change, board).study.studied, 0)
    assert.equal(markStudied(evidence.db, change.id, ['u1', 'u1']), 1)
    const key = answerKey(evidence, defense, change, board)
    assert.equal(key.study.studied, 1)
    assert.deepEqual(key.study.items.map(i => [i.id, i.studied]), [['u1', true], ['pr', false]])
  })
})

describe('the brief', () => {
  test('one self-contained page: every question, the answers, quotes, charts and the re-read list', () => {
    const { evidence, defense, change, board } = setup()
    defense.setEnabled(change.id, true)
    const html = toBriefHtml(answerKey(evidence, defense, change, board))
    assert.match(html, /^<!doctype html>/)
    assert.ok(!/<script/i.test(html), 'no scripts')
    assert.match(html, /default-src 'none'/)
    for (const id of ['how_it_works', 'why_not', 'hostile', 'data_structure', 'where_fails', 'impact', 'study']) assert.match(html, new RegExp(`id="${id}"`), id)
    assert.match(html, /<title>Defense brief: Quests &lt;beta&gt;<\/title>/, 'escaped')
    assert.match(html, /<h3>Reuse &lt;tables&gt;<\/h3>/)
    assert.match(html, /<s>a new wars table<\/s>/, 'the option that lost')
    assert.match(html, /<span class="who">You said<\/span>Use the existing table/)
    assert.match(html, /Red flag: the agent picked it/)
    assert.match(html, /<span class="gap">no rate limit<\/span>/)
    assert.match(html, /81 via imports/)
    assert.match(html, /class="cite inferred"/)
    assert.match(html, /Nothing on the board answers this yet/, 'data structures has no card here')
    assert.match(html, /0 of 2 read/)
  })

  test('the diagram lays parts out by flow and survives a cycle', () => {
    const svg = diagramSvg({ summary: '', evidence: [], parts: [{ id: 'a', name: 'A', does: 'x' }, { id: 'b', name: 'B', does: 'y' }, { id: 'c', name: 'C <c>', does: 'z' }], flows: [{ from: 'a', to: 'b', label: '1', evidence: [] }, { from: 'b', to: 'c', label: '2', evidence: [] }, { from: 'c', to: 'a', label: '3', evidence: [] }] })
    assert.match(svg, /^<svg/)
    assert.equal((svg.match(/class="node"/g) ?? []).length, 3)
    assert.equal((svg.match(/class="edge"/g) ?? []).length, 3)
    assert.match(svg, /C &lt;c&gt;/)
  })

  test('the Markdown brief carries the answers too', () => {
    const { evidence, defense, change, board } = setup()
    defense.setEnabled(change.id, true)
    const md = toBriefMarkdown(answerKey(evidence, defense, change, board))
    assert.match(md, /^# Defense brief: Quests <beta>/)
    assert.match(md, /## 1\. How does it work\?/)
    assert.match(md, /1\. Game loop → Rules: GlobalQuestDate/)
    assert.match(md, /- \*\*Local time\*\* \*\*Red flag: the agent picked it\.\*\* _\(inferred\)_/)
    assert.match(md, /> You: Use the existing table/)
    assert.match(md, /- \[ \] \[#298\]\(https:\/\/github\.com\/o\/r\/pull\/298\)/)
  })

  test('with readiness off the brief only explains: no score, grades, re-read list or test history', () => {
    const { evidence, defense, change, board } = setup()
    assert.equal(defense.enabled(change.id), false, 'off until turned on or tested')
    const key = answerKey(evidence, defense, change, board)
    assert.equal(key.tracking, false)
    const html = toBriefHtml(key)
    assert.ok(!/class="ring"/.test(html), 'no readiness ring')
    assert.ok(!/id="study"/.test(html), 'no re-read list')
    assert.ok(!/Your answer/.test(html), 'no answers of yours')
    assert.ok(!/Not asked yet|Can.t explain|Defended/i.test(html.replace(/<style>[\s\S]*?<\/style>/, '')), 'no standings')
    assert.ok(!/drills?,|tests?,/.test(html), 'no test history in the footer')
    assert.match(html, /<h3>Reuse &lt;tables&gt;<\/h3>/, 'the explanation stays')
    assert.match(html, /Red flag: the agent picked it/, 'whose reason a decision was is part of the explanation')
    const md = toBriefMarkdown(key)
    assert.ok(!/Readiness|\| Question \| Status \||Re-read/.test(md))
    defense.setEnabled(change.id, true)
    assert.match(toBriefHtml(answerKey(evidence, defense, change, board)), /class="ring"/, 'turning it on brings them back')
  })
})
