import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { answerKey } from '../src/defense/answers.ts'
import { optionsMarkdown, riskSvg, toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore, makeQuestions } from '../src/defense/defense.ts'
import { OPTIONS_TITLE, RISK_TITLE, layoutOptions, layoutRiskMatrix, optionsLines, parseOptions, riskLevels, riskLines, type OptionsMatrix } from '../src/diagrams.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { changeMap } from '../src/whathappened/analyze.ts'
import { buildWhatHappened, decisionMatrix, layoutWhatHappened } from '../src/whathappened/build.ts'
import { FINDINGS_SYSTEM, normalizeFindings } from '../src/whathappened/findings.ts'
import { buildPack } from '../src/whathappened/pack.ts'
import { freshStore } from './helpers.ts'

const session = (id: string, role: 'user' | 'assistant', text: string, at = 1): EvidenceRecord => ({
  id,
  source: 'claude-code',
  kind: 'session_message',
  at,
  ref: { kind: 'session', source: 'claude-code', sessionId: 's1', at: '2026-11-30T10:00:00Z' },
  title: text.slice(0, 40),
  text,
  meta: { role }
})
const records = [session('u1', 'user', 'Use Redis, Postgres is too slow for this.'), session('a1', 'assistant', 'Redis adds a service to run; Postgres is simpler.', 2), session('a2', 'assistant', 'TODO: retry on timeout.', 3)]
const pack = buildPack(records)
const handle = (id: string) => Object.entries(pack.handles).find(([, v]) => v === id)![0]

const compared = {
  title: 'Cache in Redis',
  decided: 'Keep sessions in Redis',
  alternatives: ['Postgres table', 'In-process map'],
  why: 'Speed',
  tradeoffs: ['another service'],
  owner: 'agent',
  criteria: ['Latency', 'latency', 'Simplicity', 'Survives restarts', 'Cost', 'Ops', 'Seventh'],
  options: [
    { name: 'Postgres table', chosen: false, ratings: [{ criterion: 'Latency', rating: 'poor', note: 'a query per hit' }, { criterion: 'simplicity', rating: 'good' }], evidence: [handle('u1')] },
    { name: 'Redis', chosen: true, ratings: [{ criterion: 'Latency', rating: 'GOOD', note: 'in memory' }, { criterion: 'Simplicity', rating: 'poor', note: 'a new service' }, { criterion: 'Nonsense', rating: 'good' }, { criterion: 'Cost', rating: 'great' }], evidence: [handle('a1'), 'E999'] },
    { name: 'In-process map', ratings: [], evidence: [] },
    { name: 'redis', ratings: [] }
  ],
  evidence: [handle('u1')]
}

describe('options and risk ratings in findings', () => {
  test('a compared decision keeps 2-5 criteria, one chosen option first, ratings on known criteria, each option cited', () => {
    const f = normalizeFindings({ decisions: [compared] }, pack, [])
    const d = f.decisions[0]!
    assert.deepEqual(d.criteria, ['Latency', 'Simplicity', 'Survives restarts', 'Cost', 'Ops'], 'deduplicated, capped at five')
    assert.deepEqual(d.options!.map(o => [o.name, o.chosen]), [['Redis', true], ['Postgres table', false], ['In-process map', false]], 'the chosen one first; a duplicate name dropped')
    assert.deepEqual(d.options![0]!.ratings, [{ criterion: 'Latency', rating: 'good', note: 'in memory' }, { criterion: 'Simplicity', rating: 'poor', note: 'a new service' }], 'unknown criteria and ratings dropped')
    assert.deepEqual(d.options![1]!.ratings.map(r => r.criterion), ['Latency', 'Simplicity'], 'criteria matched in any case, spelled as listed')
    assert.deepEqual(d.options![0]!.evidence, ['a1'], 'unknown handles dropped')
    assert.equal(d.options![2]!.inferred, true, 'an uncited option is inferred')
  })

  test('without the new fields, or with too little to compare, a decision has no matrix', () => {
    const f = normalizeFindings(
      {
        decisions: [
          { title: 'Old', decided: 'x', alternatives: [], why: 'y', tradeoffs: [], evidence: [] },
          { title: 'One criterion', decided: 'x', criteria: ['speed'], options: [{ name: 'a', chosen: true, ratings: [] }, { name: 'b', ratings: [] }] },
          { title: 'One option', decided: 'x', criteria: ['speed', 'cost'], options: [{ name: 'a', ratings: [] }] },
          { title: 'Nobody chosen', decided: 'x', criteria: ['speed', 'cost'], options: [{ name: 'a', ratings: [] }, { name: 'b', chosen: 'yes', ratings: [] }] }
        ],
        risks: [{ title: 'Old risk', kind: 'risk', detail: 'd', evidence: [] }, { title: 'Rated', kind: 'follow_up', detail: 'd', likelihood: 'High', impact: 'severe', evidence: [] }]
      },
      pack,
      []
    )
    assert.deepEqual(f.decisions.map(d => 'criteria' in d), [false, false, false, true])
    assert.deepEqual(f.decisions[3]!.options!.map(o => [o.name, o.chosen]), [['a', true], ['b', false]], 'with none marked, the first is the chosen one')
    assert.deepEqual([f.risks[0]!.likelihood, f.risks[0]!.impact], [undefined, undefined])
    assert.deepEqual([f.risks[1]!.likelihood, f.risks[1]!.impact], ['high', undefined], 'levels any case; unknown ones dropped')
  })

  test('the prompt asks for both, and the merge pass keeps them', () => {
    assert.match(FINDINGS_SYSTEM, /"criteria": \[/)
    assert.match(FINDINGS_SYSTEM, /"chosen": true \| false/)
    assert.match(FINDINGS_SYSTEM, /"likelihood": "low" \| "medium" \| "high"/)
    assert.match(FINDINGS_SYSTEM, /Each option cites what it rests on/)
    assert.match(FINDINGS_SYSTEM, /Cite\. Every item lists the handles it rests on/, 'the evidence rules stay')
  })
})

const matrix: OptionsMatrix = {
  criteria: ['Latency', 'Simplicity | ops'],
  options: [
    { name: 'Redis (v7): fast', chosen: true, inferred: false, cells: [{ rating: 'good', note: 'in memory' }, { rating: 'poor', note: 'one more | service' }] },
    { name: 'Postgres', chosen: false, inferred: true, cells: [{ note: '' }, { note: 'unclear' }] }
  ]
}

describe('matrix geometry', () => {
  test('a decision card carries its matrix as lines that read back', () => {
    const lines = optionsLines(matrix)
    assert.equal(lines[0], 'Compared on: Latency | Simplicity / ops')
    assert.equal(lines[1], '▸ Redis [v7] - fast (chosen): good, in memory | poor, one more / service')
    assert.equal(lines[2], '▸ Postgres (inferred): ? | ?, unclear')
    const back = parseOptions(['Decided: Redis', ...lines, 'Red flag: the agent picked it'].join('\n'))!
    assert.deepEqual(back.criteria, ['Latency', 'Simplicity / ops'])
    assert.deepEqual(back.options.map(o => [o.name, o.chosen, o.inferred]), [['Redis [v7] - fast', true, false], ['Postgres', false, true]])
    assert.deepEqual(back.options[1]!.cells, [{ note: '' }, { note: 'unclear' }])
    assert.equal(parseOptions('Decided: x\nOptions: a; b'), null, 'a card without a matrix has none')
    assert.deepEqual(optionsLines({ criteria: ['a'], options: matrix.options }), [], 'too little to compare writes nothing')
  })

  test('matrices stack, one column per option, the chosen column outlined', () => {
    const l = layoutOptions([
      { id: 'a', title: 'A', matrix, redFlag: true },
      { id: 'b', title: 'B', matrix: { criteria: ['x', 'y', 'z'], options: [...matrix.options, { name: 'Third', chosen: false, inferred: false, cells: [] }].map(o => ({ ...o, cells: [{ note: '' }, { note: '' }, { note: '' }] })) }, redFlag: false }
    ])
    assert.equal(l.blocks.length, 2)
    assert.equal(l.width, 20 + 170 + 3 * 150 + 20, 'as wide as the decision with most options')
    const [a, b] = l.blocks
    assert.ok(b!.y >= a!.y + a!.height, 'stacked without overlap')
    assert.ok(l.height >= b!.y + b!.height)
    assert.equal(a!.rows.length, 2)
    assert.equal(a!.rows[0]!.cells[0]!.text, 'good · in memory')
    assert.equal(a!.rows[0]!.cells[1]!.text, 'not assessed')
    assert.deepEqual(a!.chosen, { x: a!.header[0]!.x, y: a!.header[0]!.y, w: 150, h: a!.header[0]!.h + 2 * 38 })
    assert.ok(a!.redFlag && !b!.redFlag)
  })

  test('risks land in their likelihood × impact cell; a crowded cell says how many more', () => {
    assert.deepEqual(riskLevels(['Detail', ...riskLines('high', 'low')].join('\n')), { likelihood: 'high', impact: 'low' })
    assert.deepEqual(riskLevels('Impact: catastrophic'), { likelihood: undefined, impact: undefined })
    const risks = [
      { id: 'a', title: 'Likely and bad', kind: 'risk' as const, likelihood: 'high' as const, impact: 'high' as const },
      { id: 'b', title: 'Unrated', kind: 'loose_end' as const },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, title: `Small ${i}`, kind: 'follow_up' as const, likelihood: 'low' as const, impact: 'low' as const }))
    ]
    const l = layoutRiskMatrix(risks)
    assert.equal(l.cells.length, 9)
    const cell = (li: string, im: string) => l.cells.find(c => c.likelihood === li && c.impact === im)!
    const a = l.dots.find(d => d.id === 'a')!
    const hh = cell('high', 'high')
    assert.ok(a.x > hh.x && a.x < hh.x + hh.w && a.y > hh.y && a.y < hh.y + hh.h, 'in the top-right cell')
    assert.equal(hh.heat, 4)
    assert.ok(cell('low', 'high').y < cell('low', 'low').y, 'impact grows upward')
    assert.equal(a.n, 1)
    assert.equal(l.unrated, 1)
    assert.deepEqual(l.dots.filter(d => d.id.startsWith('c')).map(d => d.n), [3, 4, 5], 'numbers follow the input; three fit with the count')
    assert.deepEqual(l.more.map(m => m.text), ['+2 more'])
  })
})

const findings = {
  summary: 'Sessions move to Redis.',
  decisions: [compared, { title: 'Plain JSON', decided: 'JSON values', alternatives: [], why: 'readable', tradeoffs: [], owner: 'person', evidence: [handle('u1')] }],
  risks: [
    { title: 'Redis down', kind: 'risk', detail: 'Logins fail', likelihood: 'low', impact: 'high', evidence: [handle('a1')] },
    { title: 'Retry', kind: 'loose_end', detail: 'No retry on timeout', likelihood: 'medium', impact: 'medium', evidence: [handle('a2')] },
    { title: 'Unrated', kind: 'follow_up', detail: 'Docs', evidence: [] }
  ]
}

describe('the board', () => {
  test('a matrix card leads the decisions and a risk grid leads the risks, drawn from the cards under them', () => {
    const f = normalizeFindings(findings, pack, [])
    const items = layoutWhatHappened('Sessions', changeMap([]), [], f)
    const cards = items.filter(i => i.kind === 'card')
    const decisions = cards.filter(c => c.kind === 'card' && c.role === 'decision')
    assert.equal(decisions[0]!.kind === 'card' && decisions[0]!.title, OPTIONS_TITLE)
    const lead = decisions[0]!
    assert.ok(decisions.slice(1).every(c => c.y > lead.y && c.group === lead.group), 'above the decision cards, in their section')
    const redis = decisions.find(c => c.kind === 'card' && c.title === 'Cache in Redis')!
    assert.ok(redis.kind === 'card')
    const m = parseOptions(redis.body)!
    assert.deepEqual(m.options.map(o => o.name), ['Redis', 'Postgres table', 'In-process map'])
    assert.deepEqual(redis.evidence, ['u1', 'a1'], "the options' citations join the card's")
    assert.deepEqual(decisionMatrix(f.decisions[0]!), m, 'the card reads back to the same matrix')
    const plain = decisions.find(c => c.kind === 'card' && c.title === 'Plain JSON')!
    assert.ok(plain.kind === 'card' && !plain.body.includes('Compared on'), 'a decision without a comparison keeps its old card')

    const risks = cards.filter(c => c.kind === 'card' && c.group === cards.find(x => x.kind === 'card' && x.title === RISK_TITLE)?.group)
    const grid = risks[0]!
    assert.ok(grid.kind === 'card' && grid.title === RISK_TITLE && grid.role === 'risk')
    assert.ok(risks.slice(1).every(c => c.y > grid.y))
    const down = risks.find(c => c.kind === 'card' && c.title === 'Risk: Redis down')!
    assert.ok(down.kind === 'card' && down.body === 'Logins fail\nLikelihood: low\nImpact: high')
    assert.ok(grid.w >= 800 && grid.h > 400, 'sized to show the grid')
  })

  test('old findings draw neither card', () => {
    const f = normalizeFindings({ decisions: [{ title: 'Old', decided: 'x', alternatives: ['y'], why: 'z', tradeoffs: [] }], risks: [{ title: 'r', kind: 'risk', detail: 'd' }] }, pack, [])
    const items = layoutWhatHappened('Old', changeMap([]), [], f)
    assert.ok(!items.some(i => i.kind === 'card' && (i.title === OPTIONS_TITLE || i.title === RISK_TITLE)))
  })
})

async function built() {
  const { store } = freshStore()
  const evidence = new EvidenceStore(store.db)
  const defense = new DefenseStore(store.db)
  const change = evidence.createChange('Sessions', { since: '2026-11-28' })
  evidence.saveCollected(change.id, [{ records, links: [], warnings: [] }])
  const { board } = await buildWhatHappened({ boards: store, evidence }, change.id, { findings })
  return { evidence, defense, change: evidence.change(change.id), board }
}

describe('the brief and the drill', () => {
  test('the lead cards are drawings, not answers: no questions about them, not counted as decisions or risks', async () => {
    const { evidence, defense, change, board } = await built()
    const questions = makeQuestions(board, 100)
    const leads = board.items.filter(i => i.kind === 'card' && (i.title === OPTIONS_TITLE || i.title === RISK_TITLE)).map(i => i.id)
    assert.equal(leads.length, 2)
    assert.ok(!questions.some(q => leads.includes(q.card)))
    const key = answerKey(evidence, defense, change, board)
    assert.deepEqual(key.five.find(s => s.kind === 'why_not')!.items.map(i => i.title), ['Cache in Redis', 'Plain JSON'])
    assert.deepEqual(key.risks.map(r => r.role), ['risk', 'loose_end', 'follow_up'])
  })

  test('"Why X and not Y?" shows each matrix as a table and the risks as a grid; no scripts', async () => {
    const { evidence, defense, change, board } = await built()
    const html = toBriefHtml(answerKey(evidence, defense, change, board))
    assert.ok(!/<script/i.test(html))
    const why = /<section class="question" id="why_not">[\s\S]*?<\/section>/.exec(html)![0]
    assert.match(why, /<h3 class="sub">How the options compare<\/h3>/)
    assert.equal((why.match(/<table class="options-matrix">/g) ?? []).length, 1, 'one table per compared decision')
    assert.match(why, /<caption>Cache in Redis <span class="flag">⚑ the agent picked it<\/span><\/caption>/)
    assert.match(why, /<th scope="col" class="chosen">Redis<span class="tag">chosen<\/span><\/th>/)
    assert.match(why, /<td class="chosen good">● good<span class="cell-note">in memory<\/span><\/td>/)
    assert.match(why, /<span class="cite inferred" title="No evidence backs this option">inferred<\/span>/, 'the uncited option says so')
    const risks = /<section id="risks">[\s\S]*?<\/section>/.exec(html)![0]
    assert.match(risks, /<svg class="risk-grid"/)
    assert.equal((risks.match(/class="risk-dot /g) ?? []).length, 2, 'the two rated ones are placed')
    assert.match(risks, /class="risk-dot loose_end"/)
    assert.match(risks, /<li class="follow_up"><span class="kind">Follow-up<\/span> <strong>Unrated<\/strong> Docs/)
    assert.ok(!/Likelihood: low/.test(risks), 'the rating lines read as words, not raw card lines')
  })

  test('the Markdown brief has the matrix and the grid as tables', async () => {
    const { evidence, defense, change, board } = await built()
    const md = toBriefMarkdown(answerKey(evidence, defense, change, board))
    assert.match(md, /\*\*How the options compare\*\*/)
    assert.match(md, /\| Weighed on \| \*\*Redis\*\* \(chosen\) \| Postgres table \| In-process map _\(inferred\)_ \|/)
    assert.match(md, /\| Latency \| good: in memory \| poor: a query per hit \| _not assessed_ \|/)
    assert.ok(!/Compared on:/.test(md), 'the raw matrix line is not repeated as a field')
    assert.match(md, /\| \*\*high\*\* \| #1 \|   \|   \|/)
    assert.match(md, /\| \*\*medium\*\* \|   \| #2 \|   \|/)
    assert.match(md, /3\. \*\*Follow-up: Unrated\*\*: Docs _\(inferred\)_/)
    assert.deepEqual(optionsMarkdown({ criteria: ['a|b', 'c'], options: matrix.options })[0], '| Weighed on | **Redis (v7): fast** (chosen) | Postgres _(inferred)_ |')
  })

  test('a grid with nothing rated draws nothing', () => {
    assert.equal(riskSvg([{ title: 'Risk: x', fields: {}, body: 'x', evidence: [], inferred: true, role: 'risk' }]), '')
  })
})
