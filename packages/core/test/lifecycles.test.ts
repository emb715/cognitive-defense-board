import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { answerKey } from '../src/defense/answers.ts'
import { dataModelSvg, stateSvg, toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore, makeQuestions } from '../src/defense/defense.ts'
import { DATA_MODEL_TITLE, cardinalityEnds, layoutEntities, layoutStates, parseDataModel, parseLifecycle, transitionLine, type EntityLayout, type StateLayout } from '../src/diagrams.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { buildWhatHappened, dataBody, lifecycleBody } from '../src/whathappened/build.ts'
import { FINDINGS_SYSTEM, normalizeFindings } from '../src/whathappened/findings.ts'
import { buildPack } from '../src/whathappened/pack.ts'
import type { Item } from '../src/types.ts'
import { freshStore } from './helpers.ts'

const records = (): EvidenceRecord[] => [
  { id: 'pr', source: 'github', kind: 'pr', at: 2, ref: { kind: 'github', url: 'https://github.com/o/r/pull/298', repo: 'o/r', number: 298 }, title: '#298 global quests', text: 'Quests go inactive → active → finished.', meta: {} },
  { id: 'u1', source: 'claude-code', kind: 'session_message', at: 1, ref: { kind: 'session', source: 'claude-code', sessionId: 's', at: '2026-11-30T10:00:00Z' }, title: 'Lock quests', text: 'Lock a quest while the boss is up.', meta: { role: 'user' } }
]

const raw = (E: (id: string) => string) => ({
  summary: 'Global quests have a lifecycle.',
  states: [
    {
      name: 'A global quest',
      states: ['inactive', { name: 'active' }, 'locked', 'Finished'],
      initial: 'Inactive',
      final: ['finished', 'nowhere'],
      transitions: [
        { from: 'inactive', to: 'active', trigger: 'start date reached', guard: 'if enough players', path: './server/quests.rs', symbol: 'start', line: 12, evidence: [E('pr')] },
        { from: 'active', to: 'locked', event: 'boss spawns', evidence: [E('u1')] },
        { from: 'locked', to: 'active', trigger: 'boss dies', evidence: [] },
        { from: 'active', to: 'finished', trigger: 'contributions full', evidence: ['E999'] },
        { from: 'active', to: 'active', trigger: 'hand-in', evidence: [] },
        { from: 'active', to: '', trigger: 'dropped: no target' }
      ],
      evidence: [E('pr')]
    },
    { name: 'Too small', states: ['only'], transitions: [] }
  ],
  data_structures: [
    {
      name: 'GlobalQuest',
      shape: 'a row per quest',
      read_write: 'read at start',
      cost: 'O(quests)',
      why: 'v0 table',
      fields: [{ name: 'id', type: 'u32', note: 'key' }, { name: 'state', type: 'QuestState' }, { name: 'boss: id', type: 'u32 · x', note: 'nullable' }, { name: '' }],
      relations: [{ to: 'contribution', cardinality: '1 – n', label: 'collects', evidence: [E('pr')] }, { to: 'Ghost', cardinality: '1–1', evidence: [] }],
      evidence: [E('pr')]
    },
    { name: 'Contribution', shape: 'rows per player', read_write: 'summed', cost: 'grows', why: 'v0', relations: [{ to: 'GlobalQuest', cardinality: 'n–1', evidence: [] }], evidence: [] },
    { name: 'Cache', shape: 'map', read_write: 'hot path', cost: 'O(1)', why: 'speed', evidence: [] }
  ]
})

describe('lifecycles and the data model in findings', () => {
  const pack = buildPack(records())
  const E = (id: string) => Object.entries(pack.handles).find(([, v]) => v === id)![0]

  test('states become lifecycles: names canonical, unknown finals and empty transitions dropped, evidence checked', () => {
    const f = normalizeFindings(raw(E), pack, [])
    assert.equal(f.lifecycles.length, 1, 'a lifecycle with one state and no transitions is no lifecycle')
    const l = f.lifecycles[0]!
    assert.deepEqual(l.states, ['inactive', 'active', 'locked', 'Finished'])
    assert.equal(l.initial, 'inactive')
    assert.deepEqual(l.finals, ['Finished'])
    assert.deepEqual(l.transitions.map(t => `${t.from}>${t.to}:${t.trigger}`), ['inactive>active:start date reached', 'active>locked:boss spawns', 'locked>active:boss dies', 'active>Finished:contributions full', 'active>active:hand-in'])
    const first = l.transitions[0]!
    assert.deepEqual([first.guard, first.path, first.symbol, first.line, first.evidence], ['enough players', 'server/quests.rs', 'start', 12, ['pr']])
    assert.equal(l.transitions[3]!.inferred, true, 'an unknown handle leaves the transition inferred')
  })

  test('fields and relations: separators stripped, relations only to structures that exist, in their spelling', () => {
    const f = normalizeFindings(raw(E), pack, [])
    const quest = f.dataStructures[0]!
    assert.deepEqual(quest.fields, [{ name: 'id', type: 'u32', note: 'key' }, { name: 'state', type: 'QuestState', note: undefined }, { name: 'boss id', type: 'u32 x', note: 'nullable' }])
    assert.deepEqual(quest.relations!.map(r => [r.to, r.cardinality, r.label, r.evidence]), [['Contribution', '1–n', 'collects', ['pr']]])
    assert.equal(f.dataStructures[2]!.fields, undefined, 'no fields: the key stays out')
  })

  test('without the new keys, findings look as they did', () => {
    const f = normalizeFindings({ summary: 's', data_structures: [{ name: 'counter', shape: 'rows', read_write: 'sum', cost: 'grows', why: 'v0', evidence: [] }] }, pack, [])
    assert.deepEqual(f.lifecycles, [])
    assert.deepEqual(Object.keys(f.dataStructures[0]!).sort(), ['area', 'cost', 'evidence', 'inferred', 'name', 'readWrite', 'shape', 'why'])
    assert.ok(/"states"/.test(FINDINGS_SYSTEM) && /"relations"/.test(FINDINGS_SYSTEM) && /"fields"/.test(FINDINGS_SYSTEM), 'the prompt asks for them')
  })
})

/** Every box and label inside the drawing, and no two boxes on top of each other. */
function assertFits(l: { width: number; height: number }, boxes: Array<{ x: number; y: number; w: number; h: number }>, points: Array<{ x: number; y: number }>) {
  assert.ok(Number.isFinite(l.width) && Number.isFinite(l.height) && l.width > 0 && l.height > 0)
  for (const b of boxes) assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= l.width && b.y + b.h <= l.height, `box inside: ${JSON.stringify(b)} in ${l.width}x${l.height}`)
  for (const p of points) assert.ok(p.x >= 0 && p.y >= 0 && p.x <= l.width && p.y <= l.height, `point inside: ${JSON.stringify(p)}`)
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'no overlap')
}
const pathPoints = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))
const stateBoxes = (l: StateLayout) => l.nodes.map(n => ({ x: n.x, y: n.y, w: l.box.w, h: l.box.h }))
const entityBoxes = (l: EntityLayout) => l.entities.map(e => ({ x: e.x, y: e.y, w: e.w, h: e.h }))

describe('state diagram geometry', () => {
  test('a card body reads back: states, start, ends, guards and anchors', () => {
    const body = lifecycleBody({
      name: 'Quest', evidence: [], inferred: false, finals: ['done'], initial: 'idle', states: ['idle', 'running', 'done'],
      transitions: [
        { from: 'idle', to: 'running', trigger: 'start: now', guard: 'ready', path: 'a.rs', line: 3, anchored: true, evidence: [], inferred: true },
        { from: 'running', to: 'done', trigger: 'stop()', path: 'b.rs', evidence: [], inferred: true },
        { from: 'running', to: 'idle', trigger: 'reset', evidence: [], inferred: true }
      ]
    })
    assert.equal(body.split('\n')[3], 'idle → running: start: now [if ready] (a.rs:3)')
    const p = parseLifecycle(`${body}\nnot a transition`)
    assert.deepEqual(p.states, ['idle', 'running', 'done'])
    assert.equal(p.initial, 'idle')
    assert.deepEqual(p.finals, ['done'])
    assert.deepEqual(p.transitions.map(t => [t.trigger, t.guard, t.path, t.line]), [['start: now', 'ready', 'a.rs', 3], ['stop()', undefined, 'b.rs', undefined], ['reset', undefined, undefined, undefined]])
    assert.equal(transitionLine({ from: 'a', to: 'b', trigger: 't', path: 'x.rs', line: 4 }), 'a → b: t (x.rs, line not found)', 'a line that was not anchored is not claimed')
  })

  test('columns by distance from the start; a cycle, a self loop and a lone state still fit, with no overlap', () => {
    const l = layoutStates({
      states: ['inactive', 'active', 'locked', 'finished', 'archived'],
      initial: 'inactive',
      finals: ['finished'],
      transitions: [
        { from: 'inactive', to: 'active', trigger: 'start date reached' },
        { from: 'active', to: 'locked', trigger: 'boss spawns' },
        { from: 'locked', to: 'active', trigger: 'boss dies' },
        { from: 'locked', to: 'inactive', trigger: 'event cancelled by an admin with a long reason' },
        { from: 'active', to: 'finished', trigger: 'full' },
        { from: 'active', to: 'active', trigger: 'hand-in' },
        { from: 'active', to: 'active', trigger: 'tick' }
      ]
    })
    const x = (n: string) => l.nodes.find(s => s.name === n)!.x
    assert.ok(x('inactive') < x('active') && x('active') < x('locked'), 'forward is left to right')
    assert.equal(x('locked'), x('finished'), 'both one step from active')
    assert.ok(x('archived') > x('locked'), 'a state with no transitions goes last, by itself')
    assert.deepEqual(l.edges.map(e => e.kind), ['forward', 'forward', 'back', 'back', 'forward', 'self', 'self'])
    assert.ok(l.nodes.find(n => n.name === 'finished')!.final && l.nodes.find(n => n.name === 'inactive')!.initial)
    assert.ok(l.start && l.start.x < x('inactive'), 'the start dot sits left of the first state')
    assert.ok(l.edges.every(e => e.text.length <= 30), 'long triggers are cut')
    const loops = l.edges.filter(e => e.kind === 'self')
    assert.ok(loops[0]!.label.y > loops[1]!.label.y, 'a second loop on one state rides higher')
    assertFits(l, stateBoxes(l), [...l.edges.flatMap(e => [...pathPoints(e.d), e.label]), { x: l.start!.x - 7, y: l.start!.y }])
  })

  test('states of one column linked both ways go round opposite sides; no initial means no start mark', () => {
    const l = layoutStates({ states: ['a', 'b', 'c'], finals: [], transitions: [{ from: 'a', to: 'b', trigger: 'go' }, { from: 'a', to: 'c', trigger: 'go' }, { from: 'b', to: 'c', trigger: 'down' }, { from: 'c', to: 'b', trigger: 'up' }] })
    const side = l.edges.filter(e => e.kind === 'side')
    assert.equal(side.length, 2)
    assert.ok(side[0]!.label.x > l.nodes.find(n => n.name === 'b')!.x + l.box.w && side[1]!.label.x < l.nodes.find(n => n.name === 'b')!.x)
    assert.equal(l.start, null)
    assertFits(l, stateBoxes(l), l.edges.flatMap(e => [...pathPoints(e.d), e.label]))
  })

  test('only lone states, and only a cycle with no way in, both lay out', () => {
    const lone = layoutStates({ states: ['x', 'y'], finals: [], transitions: [] })
    assertFits(lone, stateBoxes(lone), [])
    const ring = layoutStates({ states: ['p', 'q'], initial: 'q', finals: [], transitions: [{ from: 'p', to: 'q', trigger: 'a' }, { from: 'q', to: 'p', trigger: 'b' }] })
    assert.ok(ring.nodes.find(n => n.name === 'q')!.x < ring.nodes.find(n => n.name === 'p')!.x, 'the initial state leads even inside a cycle')
    assertFits(ring, stateBoxes(ring), ring.edges.flatMap(e => [...pathPoints(e.d), e.label]))
  })
})

describe('data model geometry', () => {
  test('a data card body reads back its fields and relations', () => {
    const body = dataBody({ name: 'Quest', shape: 's', readWrite: '', cost: '', why: '', evidence: [], inferred: true, fields: [{ name: 'id', type: 'HashMap<u32, Vec<u8>>', note: 'key' }, { name: 'owner', type: 'Player::Id' }], relations: [{ to: 'Contribution', cardinality: '1–n', label: 'collects', evidence: [], inferred: true }, { to: 'Self', cardinality: '', evidence: [], inferred: true }] })
    assert.match(body, /^Shape: s\nRead and written: not recorded/)
    const m = parseDataModel(body)
    assert.deepEqual(m.fields, [{ name: 'id', type: 'HashMap<u32, Vec<u8>>', note: 'key' }, { name: 'owner', type: 'Player::Id', note: undefined }])
    assert.deepEqual(m.relations, [{ cardinality: '1–n', to: 'Contribution', label: 'collects' }, { cardinality: '', to: 'Self', label: undefined }])
    assert.deepEqual(cardinalityEnds('1–n'), ['1', 'n'])
    assert.deepEqual(cardinalityEnds('0..1-n'), ['0..1', 'n'])
    assert.equal(cardinalityEnds('many'), null)
  })

  test('related entities sit side by side; a self relation, a cycle and a loner fit with no overlap', () => {
    const field = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, type: 'u32' }))
    const l = layoutEntities([
      { id: 'q', name: 'Quest', fields: field(3), relations: [{ to: 'c', cardinality: '1–n', label: 'collects' }, { to: 'q', cardinality: '1–n', label: 'parent' }] },
      { id: 'c', name: 'Contribution', fields: field(12), relations: [{ to: 'p', cardinality: 'n–1' }] },
      { id: 'p', name: 'Player', fields: field(2), relations: [{ to: 'q', cardinality: 'many' }, { to: 'ghost', cardinality: '1–1' }] },
      { id: 'x', name: 'Cache', fields: [], relations: [], note: 'a map in memory' }
    ])
    assert.equal(l.edges.length, 4, 'a relation to nothing is not drawn')
    const q = l.entities.find(e => e.id === 'q')!
    const c = l.entities.find(e => e.id === 'c')!
    assert.ok(c.x > q.x, 'a related entity goes in the next column')
    assert.equal(c.rows.length, 8)
    assert.equal(c.more, 4, 'long field lists say how many more')
    assert.deepEqual(l.edges[0]!.ends.map(e => e.text), ['1', 'n'])
    assert.equal(l.edges[3]!.ends.length, 0)
    assert.equal(l.edges[3]!.label?.text, 'many', 'a cardinality that is not two ends reads in the middle')
    assert.equal(l.entities.find(e => e.id === 'x')!.note, 'a map in memory')
    assertFits(l, entityBoxes(l), l.edges.flatMap(e => [...pathPoints(e.path), ...e.ends, ...(e.label ? [e.label] : [])]))
  })

  test('a single entity with no relations still lays out', () => {
    const l = layoutEntities([{ id: 'a', name: 'A', fields: [], relations: [] }])
    assertFits(l, entityBoxes(l), [])
  })
})

describe('on the board and in the brief', () => {
  async function built() {
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const defense = new DefenseStore(store.db)
    const change = evidence.createChange('Quests', { since: '2026-11-28' })
    evidence.saveCollected(change.id, [{ records: records(), links: [], warnings: [] }])
    const pack = buildPack(records())
    const E = (id: string) => Object.entries(pack.handles).find(([, v]) => v === id)![0]
    const { board } = await buildWhatHappened({ boards: store, evidence }, change.id, { findings: raw(E) })
    return { store, evidence, defense, change: evidence.change(change.id), board }
  }
  const groupOf = (items: Item[], title: string) => items.find((i): i is Extract<Item, { kind: 'group' }> => i.kind === 'group' && i.title === title)!

  test('a Lifecycles section with one card per lifecycle, sized to draw it, inside its frame', async () => {
    const { board } = await built()
    const group = groupOf(board.items, 'Lifecycles')
    const cards = board.items.filter(i => i.kind === 'card' && i.role === 'lifecycle')
    assert.equal(cards.length, 1)
    const card = cards[0]!
    assert.ok(card.kind === 'card' && group.kind === 'group' && card.group === group.id)
    assert.match(card.body, /^States: inactive, active, locked, Finished\nStarts in: inactive\nEnds in: Finished\ninactive → active: start date reached \[if enough players\] \(server\/quests\.rs, line not found\)/)
    assert.deepEqual(card.evidence?.sort(), ['pr', 'u1'], 'the lifecycle and its transitions cite')
    const l = layoutStates(parseLifecycle(card.body))
    const scale = Math.min(1, (card.w - 24) / l.width)
    assert.ok(card.h >= 48 + l.height * scale + 44, 'tall enough for the drawing, its title and citations')
    assert.ok(card.x >= group.x && card.y >= group.y && card.x + card.w <= group.x + group.w && card.y + card.h <= group.y + group.h, 'inside the section')
    const top = (t: string) => groupOf(board.items, t).y
    assert.ok(top('Summary') < top('Lifecycles') && top('Lifecycles') < top('Data structures'), 'with how it works, before the rest')
  })

  test('the data structures section leads with a data model card, sized to it; the others carry fields and relations', async () => {
    const { board } = await built()
    const group = groupOf(board.items, 'Data structures')
    const data = board.items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.role === 'data')
    const lead = data.find(c => c.title === DATA_MODEL_TITLE)!
    assert.ok(lead && group.kind === 'group' && lead.group === group.id)
    assert.ok(data.filter(c => c !== lead).every(c => c.y >= lead.y + lead.h), 'the structures sit under the drawing')
    const quest = data.find(c => c.title === 'GlobalQuest')!
    assert.deepEqual(parseDataModel(quest.body).relations, [{ cardinality: '1–n', to: 'Contribution', label: 'collects' }])
    const l = layoutEntities(data.filter(c => c !== lead).map(c => ({ id: c.id, name: c.title, ...parseDataModel(c.body), note: /^Shape: (.*)$/m.exec(c.body)?.[1] })))
    assert.ok(lead.h >= 48 + l.height * Math.min(1, (lead.w - 24) / l.width) + 44)
    for (const c of data) assert.ok(c.x + c.w <= group.x + group.w && c.y + c.h <= group.y + group.h, 'inside the section')
  })

  test('without fields or relations there is no data model card, and without states no Lifecycles section', async () => {
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const change = evidence.createChange('Plain', { since: '2026-11-28' })
    evidence.saveCollected(change.id, [{ records: records(), links: [], warnings: [] }])
    const { board } = await buildWhatHappened({ boards: store, evidence }, change.id, { findings: { summary: 's', data_structures: [{ name: 'counter', shape: 'rows', read_write: 'sum', cost: 'grows', why: 'v0', evidence: [] }] } })
    assert.ok(!board.items.some(i => i.kind === 'card' && i.title === DATA_MODEL_TITLE))
    assert.ok(!board.items.some(i => i.kind === 'group' && i.title === 'Lifecycles'))
  })

  test('the drill asks for the lifecycle and never about the data model card itself', async () => {
    const { board } = await built()
    const qs = makeQuestions(board, 200)
    const lead = board.items.find(i => i.kind === 'card' && i.title === DATA_MODEL_TITLE)!
    assert.ok(!qs.some(q => q.card === lead.id))
    const life = qs.find(q => q.prompt.startsWith('Walk me through the lifecycle of A global quest'))
    assert.equal(life?.kind, 'data_flow')
  })

  test('the brief draws the lifecycle under how it works and the data model under data structures', async () => {
    const { evidence, defense, change, board } = await built()
    const key = answerKey(evidence, defense, change, board)
    assert.equal(key.lifecycles.length, 1)
    assert.equal(key.lifecycles[0]!.transitions.length, 5)
    assert.deepEqual(key.dataModel!.map(e => e.name), ['GlobalQuest', 'Contribution', 'Cache'])
    const data = key.five.find(s => s.kind === 'data_structure')!
    assert.ok(!data.items.some(i => i.title === DATA_MODEL_TITLE), 'the drawing is not a row of the table')
    const html = toBriefHtml(key)
    const how = html.slice(html.indexOf('id="how_it_works"'), html.indexOf('id="why_not"'))
    assert.match(how, /<svg class="states"[^>]*aria-label="A global quest: 4 states and 5 transitions"/)
    assert.match(how, /class="state-start"/)
    const ds = html.slice(html.indexOf('id="data_structure"'), html.indexOf('id="where_fails"'))
    assert.match(ds, /<svg class="data-model"[^>]*aria-label="Data model: 3 structures and 2 relations"/)
    assert.match(ds, /class="cardinality"[^>]*>1</)
    const md = toBriefMarkdown(key)
    assert.match(md, /\*\*Lifecycle: A global quest\*\* \(starts in inactive; ends in Finished\)/)
    assert.match(md, /- inactive → active: start date reached \(if enough players\)/)
    assert.match(md, /  - Fields: id \(u32, key\); state \(QuestState\); boss id \(u32 x, nullable\)/)
    assert.match(md, /  - Relations: 1 to n Contribution \(collects\)/)
    assert.ok(!/ - Fields: \n/.test(md), 'empty field lines are left out')
  })

  test('the svg helpers escape what they draw', () => {
    const svg = stateSvg({ title: '<x>', states: ['a<b', 'c'], finals: ['c'], transitions: [{ from: 'a<b', to: 'c', trigger: '"go"' }], evidence: [] })
    assert.ok(!svg.includes('a<b') && svg.includes('a&lt;b') && svg.includes('&quot;go&quot;'))
    assert.ok(svg.includes('class="inner"'), 'a final state is double-bordered')
    const model = dataModelSvg([{ id: '1', name: '<T>', fields: [{ name: 'x', type: 'Vec<u8>' }], relations: [] }])
    assert.ok(!model.includes('<T>') && model.includes('Vec&lt;u8&gt;'))
  })
})
