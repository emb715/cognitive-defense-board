import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CONTEXT_TITLE, THREAT_TITLE, contextBody, isGap, layoutContext, layoutThreat, parseContext, threatOf, type ContextInput, type ThreatInput } from '../src/context-diagrams.ts'
import { answerKey } from '../src/defense/answers.ts'
import { glossHtml, toBriefHtml, toBriefMarkdown } from '../src/defense/brief.ts'
import { DefenseStore, makeQuestions } from '../src/defense/defense.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import type { EvidenceRecord } from '../src/evidence/types.ts'
import { GLOSSARY_TITLE, exactCase, findTerms, glossaryBody, parseGlossary, splitTerms, type Term } from '../src/glossary.ts'
import type { Item } from '../src/types.ts'
import { buildWhatHappened } from '../src/whathappened/build.ts'
import { normalizeFindings } from '../src/whathappened/findings.ts'
import { buildPack } from '../src/whathappened/pack.ts'
import { freshStore } from './helpers.ts'

const sha = 'a'.repeat(40)
const records = (): EvidenceRecord[] => [
  { id: 'git:commit:a', source: 'git', kind: 'commit', at: Date.UTC(2026, 10, 28), ref: { kind: 'commit', repo: '/r', sha }, title: 'feat(server): installments', text: '', meta: { sha, short: 'aaaaaaa', files: 2 } },
  {
    id: 'git:file:a:server/src/billing/plan.rs',
    source: 'git',
    kind: 'file_change',
    at: Date.UTC(2026, 10, 28),
    ref: { kind: 'commit', repo: '/r', sha, path: 'server/src/billing/plan.rs', line: 1 },
    title: 'A server/src/billing/plan.rs',
    text: '@@ -0,0 +1 @@\n+pub struct Installment {}',
    meta: { sha, path: 'server/src/billing/plan.rs', status: 'A', additions: 40, deletions: 0 }
  },
  {
    id: 'git:file:a:client/src/ui/pay.tsx',
    source: 'git',
    kind: 'file_change',
    at: Date.UTC(2026, 10, 28),
    ref: { kind: 'commit', repo: '/r', sha, path: 'client/src/ui/pay.tsx', line: 1 },
    title: 'M client/src/ui/pay.tsx',
    text: '@@ -1 +1 @@\n-old\n+new',
    meta: { sha, path: 'client/src/ui/pay.tsx', status: 'M', additions: 10, deletions: 2 }
  },
  { id: 'gh:pr:o/r#7', source: 'github', kind: 'pr', at: Date.UTC(2026, 10, 29), ref: { kind: 'github', url: 'https://github.com/o/r/pull/7', repo: 'o/r', number: 7 }, title: '#7 installments', text: 'Pay in installments.', meta: {} }
]

const pack = buildPack(records())
const h = (id: string) => Object.entries(pack.handles).find(([, v]) => v === id)![0]

const full = () => ({
  summary: 'Players can pay in installments.',
  overview: { summary: 'The client asks; the server plans.', parts: [{ name: 'Pay screen', does: 'asks', evidence: [] }, { name: 'Planner', does: 'splits', evidence: [] }], flows: [{ from: 'Pay screen', to: 'Planner', carries: 'a plan request', evidence: [] }] },
  context: {
    system: 'Argentum',
    does: 'an online role-playing game',
    summary: 'The change adds installments to the server and the pay screen.',
    actors: [{ name: 'Player', does: 'buys items', to: 'Game client', evidence: [h('gh:pr:o/r#7')] }],
    neighbours: [{ name: 'Payment provider', does: 'charges cards', to: 'game server', area: 'server/billing', evidence: ['E999'] }],
    containers: [
      { name: 'Game client', does: 'draws the pay screen', changed: false, area: 'client/ui', evidence: [] },
      { name: 'Game server', does: 'runs the rules', changed: false, area: 'server/billing', evidence: [h('git:file:a:server/src/billing/plan.rs')] },
      { name: 'Database', does: 'stores accounts', changed: 'yes', evidence: [] },
      { name: 'game server', does: 'a duplicate', evidence: [] }
    ],
    evidence: [h('gh:pr:o/r#7')]
  },
  boundaries: [
    { actor: 'a player', can_reach: 'plan requests', crosses: 'a plan request', zone: 'Game server', check: 'the planner caps the count', gap: '', evidence: [h('gh:pr:o/r#7')] },
    { actor: 'a player', can_reach: 'the amount', crosses: 'an amount', zone: 'Game server', check: 'none', gap: 'negative amounts pass', evidence: [] },
    { actor: 'the payment provider', can_reach: 'webhooks', check: 'a signature check', evidence: [] }
  ],
  glossary: [
    { term: 'Installment', meaning: 'One of the payments a purchase is split into.', evidence: [h('gh:pr:o/r#7')] },
    { term: 'GlobalQuestDate', meaning: 'The server\'s in-game date.', evidence: [] },
    { term: 'installment', meaning: 'a duplicate in another case', evidence: [] },
    { term: '', meaning: 'no term', evidence: [] },
    { term: 'a whole sentence is not a term at all', meaning: 'dropped', evidence: [] }
  ]
})

describe('normalizing the new findings', () => {
  test('context, glossary and boundary zones are cited and checked', () => {
    const f = normalizeFindings(full(), pack, ['server/billing', 'client/ui'])
    const c = f.context!
    assert.equal(c.system, 'Argentum')
    assert.deepEqual(c.evidence, ['gh:pr:o/r#7'])
    assert.deepEqual(c.containers.map(k => k.name), ['Game client', 'Game server', 'Database'], 'a duplicate container (any case) is dropped')
    assert.deepEqual(c.containers.map(k => k.changed), [true, true, false], 'a container holding a changed area is changed; "yes" is not true')
    assert.equal(c.neighbours[0]!.to, 'Game server', '`to` is matched to a container, any case')
    assert.equal(c.neighbours[0]!.inferred, true, 'an unknown handle is dropped and the box marked inferred')
    assert.equal(c.actors[0]!.to, 'Game client')
    assert.equal(f.boundaries[0]!.zone, 'Game server')
    assert.equal(f.boundaries[0]!.crosses, 'a plan request')
    assert.equal(f.boundaries[2]!.zone, undefined)
    assert.deepEqual(f.glossary!.map(t => t.term), ['Installment', 'GlobalQuestDate'], 'no duplicates in another case, no empty terms, no sentences')
    assert.deepEqual(f.glossary![0]!.evidence, ['gh:pr:o/r#7'])
    assert.equal(f.glossary![1]!.inferred, true)
  })

  test('without them: no context, an empty glossary, boundaries as before', () => {
    const f = normalizeFindings({ summary: 's', boundaries: [{ actor: 'a player', can_reach: 'x', check: 'y', evidence: [] }] }, pack, [])
    assert.equal(f.context, null)
    assert.deepEqual(f.glossary, [])
    assert.equal(f.boundaries[0]!.zone, undefined)
    assert.equal(normalizeFindings({ context: { summary: 'nothing named' } }, pack, []).context, null, 'a context naming no system and no container is dropped')
    assert.equal(normalizeFindings({ context: ['not', 'an object'] }, pack, []).context, null)
  })

  test('at most 15 glossary terms', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ term: `term${i}`, meaning: 'm', evidence: [] }))
    assert.equal(normalizeFindings({ glossary: many }, pack, []).glossary!.length, 15)
  })
})

describe('glossary terms in text', () => {
  const terms: Term[] = [
    { term: 'installment', meaning: 'a payment' },
    { term: 'GlobalQuestDate', meaning: 'the in-game date' },
    { term: 'quest log', meaning: 'the list of quests' }
  ]
  const found = (text: string) => findTerms(text, terms).map(m => text.slice(m.start, m.end))

  test('whole words only, plural words too', () => {
    assert.deepEqual(found('Each installment is due monthly; installments add up.'), ['installment', 'installments'])
    assert.deepEqual(found('reinstallment and installmentation are other words'), [])
    assert.deepEqual(found('The quest log (quest log) lists them.'), ['quest log', 'quest log'])
  })

  test('plain words in any case, identifiers exactly as written', () => {
    assert.equal(exactCase('GlobalQuestDate'), true)
    assert.equal(exactCase('max_hp'), true)
    assert.equal(exactCase('Installment'), false)
    assert.deepEqual(found('Installment first. GlobalQuestDate ticks; globalquestdate does not.'), ['Installment', 'GlobalQuestDate'])
    assert.deepEqual(found('GlobalQuestDates is another name'), [])
  })

  test('never inside code: backticks, paths, calls, members, identifiers', () => {
    assert.deepEqual(found('Read `installment` and `GlobalQuestDate::now()`.'), [])
    assert.deepEqual(found('server/src/installment.rs and GlobalQuestDate() and self.installment and installment_id'), [])
    assert.deepEqual(found('Ends with GlobalQuestDate.'), ['GlobalQuestDate'], 'sentence punctuation is not code')
  })

  test('the longest term wins and matches never overlap', () => {
    const t: Term[] = [{ term: 'quest', meaning: 'q' }, { term: 'quest log', meaning: 'ql' }]
    assert.deepEqual(findTerms('the quest log and a quest', t).map(m => m.term.term), ['quest log', 'quest'])
    assert.deepEqual(splitTerms('a quest!', t), ['a ', { text: 'quest', term: t[0] }, '!'])
  })

  test('the glossary card body round-trips', () => {
    const body = glossaryBody([{ term: 'Installment', meaning: 'one payment\nof several' }, { term: 'GQD', meaning: 'date' }])
    assert.deepEqual(parseGlossary(`${body}\nnot a term line`), [{ term: 'Installment', meaning: 'one payment of several' }, { term: 'GQD', meaning: 'date' }])
  })
})

const threats: ThreatInput[] = [
  { id: 'b1', actor: 'a player', zone: 'Game server', crosses: 'a plan request', check: 'the planner caps the count', gap: '' },
  { id: 'b2', actor: 'a player', zone: 'Game server', crosses: 'an amount', check: '', gap: 'negative amounts pass' },
  { id: 'b3', actor: 'the payment provider', zone: 'Database', crosses: 'webhooks', check: 'a signature check', gap: 'replays' }
]

describe('the threat model layout', () => {
  test('one dashed zone per trusted part, each input inside its zone, crossing at its edge', () => {
    const l = layoutThreat(threats)
    assert.deepEqual(l.zones.map(z => z.name), ['Game server', 'Database'])
    assert.deepEqual(l.actors.map(a => a.name), ['a player', 'the payment provider'])
    for (const [n, i] of l.inputs.entries()) {
      const zone = l.zones.find(z => z.name === threats[n]!.zone)!
      assert.ok(i.box.x > zone.x && i.box.x + i.box.w < zone.x + zone.w && i.box.y > zone.y && i.box.y + i.box.h < zone.y + zone.h, `input ${n} inside its zone`)
      assert.equal(i.gate.x, zone.x, 'it crosses at the zone edge')
      assert.ok(i.label.x < zone.x, 'its check sits outside, on the arrow')
    }
    for (const a of l.actors) assert.ok(a.x + a.w < l.zones[0]!.x, 'actors sit outside every zone')
    assert.ok(l.actors[1]!.y >= l.actors[0]!.y + l.actors[0]!.h, 'actors do not overlap')
    assert.ok(l.height >= Math.max(...l.zones.map(z => z.y + z.h), ...l.actors.map(a => a.y + a.h)))
  })

  test('red when nothing checks it or a gap is known', () => {
    assert.deepEqual(layoutThreat(threats).inputs.map(i => i.gap), [false, true, true])
    assert.equal(layoutThreat(threats).inputs[1]!.label.text, 'no check')
    assert.equal(isGap({ check: 'not recorded', gap: '' }), true)
    assert.equal(isGap({ check: 'a check', gap: 'none' }), false)
  })

  test('a boundary card reads back into an input', () => {
    assert.deepEqual(threatOf({ id: 'c', title: 'If a player is hostile', body: 'Sends: a hand-in\nCrosses into: server\nCan reach: quests\nStopped by: not recorded\nGap: no rate limit' }), {
      id: 'c', actor: 'a player', zone: 'server', crosses: 'a hand-in', check: '', gap: 'no rate limit'
    })
    const old = threatOf({ id: 'd', title: 'If a client is hostile', body: 'Can reach: hand-ins\nStopped by: checks' })!
    assert.equal(old.zone, 'The system', 'a card from before zones lands in one default zone')
    assert.equal(old.crosses, 'hand-ins')
    assert.equal(threatOf({ id: 'e', title: THREAT_TITLE, body: '' }), null)
  })
})

const context: ContextInput = {
  summary: 'Adds installments.',
  system: { name: 'Argentum', does: 'an online game' },
  people: [{ name: 'Player', does: 'buys items', to: 'Game client' }, { name: 'Admin', does: 'refunds' }],
  externals: [{ name: 'Payment provider', does: 'charges cards', to: 'Game server' }],
  containers: [
    { name: 'Game client', does: 'draws screens', changed: true },
    { name: 'Game server', does: 'runs rules', changed: true },
    { name: 'Database', does: 'stores accounts', changed: false },
    { name: 'Worker', does: 'sends mail', changed: false }
  ]
}

describe('the system context layout', () => {
  test('containers inside the system, people above it, neighbours beside it, nothing overlapping', () => {
    const l = layoutContext(context)
    const s = l.system
    for (const k of l.containers) assert.ok(k.x >= s.x && k.x + k.w <= s.x + s.w && k.y >= s.y && k.y + k.h <= s.y + s.h, `${k.name} inside the system`)
    for (const p of l.people) assert.ok(p.y + p.h < s.y, `${p.name} above it`)
    for (const e of l.externals) assert.ok(e.x > s.x + s.w, `${e.name} beside it`)
    const boxes = [...l.people, ...l.containers, ...l.externals]
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.name} and ${b.name} overlap`)
    for (const b of [...boxes, s]) assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= l.width && b.y + b.h <= l.height, `${b.name} inside the drawing`)
    assert.deepEqual(l.containers.map(k => k.changed), [true, true, false, false])
    assert.deepEqual(l.edges.map(e => `${e.from}>${e.to}`), ['Player>Game client', 'Admin>Argentum', 'Game server>Payment provider'])
  })

  test('a container people use sits in the top row, so their arrow crosses no other box', () => {
    const l = layoutContext({ ...context, people: [{ name: 'Admin', does: 'refunds', to: 'Worker' }] })
    const worker = l.containers.find(k => k.name === 'Worker')!
    assert.equal(worker.y, Math.min(...l.containers.map(k => k.y)))
    assert.equal(l.containers.length, 4)
  })

  test('the card body round-trips, and a system with no containers is one box', () => {
    assert.deepEqual(parseContext(contextBody(context)), context)
    const lone = layoutContext({ summary: '', system: { name: 'Tool', does: 'does a thing' }, people: [], externals: [], containers: [] })
    assert.ok(lone.system.lines.length > 0)
    assert.equal(parseContext('just words'), null)
  })
})

describe('building the board', () => {
  async function built(findings: unknown) {
    const { store } = freshStore()
    const evidence = new EvidenceStore(store.db)
    const change = evidence.createChange('Pay', { since: '2026-11-28' })
    evidence.saveCollected(change.id, [{ records: records(), links: [], warnings: [] }])
    const result = await buildWhatHappened({ boards: store, evidence }, change.id, { findings })
    return { ...result, store, evidence, change: evidence.change(change.id) }
  }
  const inGroup = (items: Item[], title: string) => {
    const g = items.find(i => i.kind === 'group' && i.title === title)!
    return items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card' && i.group === g.id).sort((a, b) => a.y - b.y || a.x - b.x)
  }
  const fits = (items: Item[]) => {
    const cards = items.filter((i): i is Extract<Item, { kind: 'card' }> => i.kind === 'card')
    for (const c of cards) {
      const g = items.find(i => i.id === c.group && i.kind === 'group')!
      assert.ok(g.kind === 'group' && c.x >= g.x && c.y >= g.y && c.x + c.w <= g.x + g.w && c.y + c.h <= g.y + g.h, `${c.title} inside its section`)
    }
    for (const [i, a] of cards.entries()) for (const b of cards.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.title} and ${b.title} overlap`)
  }

  test('the context leads "How it works", the threat model leads "Trust boundaries", the glossary sits under the summary', async () => {
    const { board } = await built(full())
    const how = inGroup(board.items, 'How it works')
    assert.equal(how[0]!.title, CONTEXT_TITLE)
    assert.equal(how[0]!.role, 'context')
    assert.equal(how[1]!.title, 'How it works', 'the parts diagram comes next')
    assert.ok(how[0]!.y < how[1]!.y)
    assert.match(how[0]!.body, /^Changed: Game server — runs the rules$/m)
    assert.ok(how[0]!.evidence!.includes('git:file:a:server/src/billing/plan.rs'), 'a box\'s evidence backs the card')

    const trust = inGroup(board.items, 'Trust boundaries')
    assert.equal(trust[0]!.title, THREAT_TITLE)
    assert.equal(trust[0]!.role, 'boundary')
    assert.equal(trust.length, 4)
    assert.match(trust[1]!.body, /^Sends: a plan request\nCrosses into: Game server\n/)

    const summary = inGroup(board.items, 'Summary')
    assert.deepEqual(summary.map(c => c.title), ['In short', GLOSSARY_TITLE])
    assert.equal(summary[1]!.role, 'glossary')
    assert.deepEqual(parseGlossary(summary[1]!.body).map(t => t.term), ['Installment', 'GlobalQuestDate'])
    fits(board.items)
  })

  test('diagram cards are sized to their drawing, and a long glossary still fits its card', async () => {
    const long = { ...full(), glossary: Array.from({ length: 15 }, (_, i) => ({ term: `Term${i}`, meaning: 'A meaning long enough to wrap across more than one line of the card, so the card has to grow to hold it all.', evidence: [] })) }
    const { board } = await built(long)
    const [ctx] = inGroup(board.items, 'How it works')
    const l = layoutContext(parseContext(ctx!.body)!)
    assert.ok(ctx!.w >= Math.min(1600, l.width), 'wide enough for the drawing at its own scale')
    assert.ok(ctx!.h >= 48 + l.height * Math.min(1, (ctx!.w - 24) / l.width), 'tall enough for it')
    const [threat] = inGroup(board.items, 'Trust boundaries')
    const t = layoutThreat(inGroup(board.items, 'Trust boundaries').slice(1).map(c => threatOf(c)!))
    assert.ok(threat!.h >= 48 + t.height * Math.min(1, (threat!.w - 24) / t.width))
    const glossary = inGroup(board.items, 'Summary')[1]!
    // About 88 characters a line at this width, 20px a line, each term on its own lines.
    const lines = parseGlossary(glossary.body).reduce((n, x) => n + Math.ceil(`${x.term} — ${x.meaning}`.length / 88), 0)
    assert.ok(glossary.h >= 48 + lines * 20, `${glossary.h} holds ${lines} lines`)
    fits(board.items)
  })

  test('without the new findings the board is as before', async () => {
    const { board } = await built({ summary: 's', overview: full().overview })
    assert.ok(!board.items.some(i => i.kind === 'card' && (i.role === 'context' || i.role === 'glossary' || i.title === THREAT_TITLE)))
    assert.equal(inGroup(board.items, 'How it works')[0]!.title, 'How it works')
  })

  test('the threat model is not a boundary to defend: no question of its own', async () => {
    const { board } = await built(full())
    const q = makeQuestions(board, 100).filter(x => x.kind === 'hostile')
    assert.equal(q.length, 3)
    assert.ok(!q.some(x => /Threat model/.test(x.prompt)))
  })

  test('the brief shows the context first, the threat picture, and a glossary with tooltips', async () => {
    const { board, evidence, store, change } = await built(full())
    const key = answerKey(evidence, new DefenseStore(store.db), change, board)
    assert.equal(key.context!.system.name, 'Argentum')
    assert.equal(key.threat!.inputs.length, 3)
    assert.equal(key.five.find(s => s.kind === 'hostile')!.items.length, 3, 'the threat model is not a row of the table')
    assert.deepEqual(key.glossary!.terms.map(t => t.term), ['Installment', 'GlobalQuestDate'])

    const html = toBriefHtml(key)
    const how = html.slice(html.indexOf('id="how_it_works"'), html.indexOf('id="why_not"'))
    assert.ok(how.indexOf('class="diagram c4"') >= 0 && how.indexOf('class="diagram c4"') < how.indexOf('class="diagram"'), 'context before the parts')
    assert.match(how, /class="c4-container changed"/)
    const hostile = html.slice(html.indexOf('id="hostile"'), html.indexOf('id="data_structure"'))
    assert.match(hostile, /class="diagram threat"/)
    assert.match(hostile, /<a href="#threat-1" target="_self"><g class="input gap">/, 'an input links to its row; a gap is red')
    assert.match(hostile, /<tr class="" id="threat-1">/)
    assert.match(html, /<section id="glossary"><h2>Glossary<\/h2><dl class="glossary"><dt>Installment<\/dt>/)
    assert.match(html, /<span class="term" title="One of the payments a purchase is split into.">installments<\/span>/, 'a term in the summary carries its meaning')
    assert.ok(!/<svg[^]*?<span class="term"[^]*?<\/svg>/.test(html.replace(/<\/svg>[^]*?<svg/g, '</svg><svg')), 'no term marked inside a drawing')
    assert.ok(!/<script/i.test(html))

    const md = toBriefMarkdown(key)
    assert.match(md, /## Glossary\n\n- \*\*Installment\*\*: One of the payments/)
    assert.match(md, /\*\*Where it sits:\*\* Argentum/)
    assert.match(md, /- a player → Game server: an amount\. Stopped by: \*\*no check\*\*\. \*\*Gap:\*\* negative amounts pass/)
  })

  test('glossing the brief leaves code, links, titles and drawings alone', () => {
    const terms: Term[] = [{ term: 'installment', meaning: 'a "payment" <part>' }]
    const out = glossHtml('<p>An installment.</p><code>installment</code><a href="x">installment</a><svg><text>installment</text><title>installment</title></svg><p class="x">installment</p>', terms)
    assert.equal(out, '<p>An <span class="term" title="a &quot;payment&quot; &lt;part&gt;">installment</span>.</p><code>installment</code><a href="x">installment</a><svg><text>installment</text><title>installment</title></svg><p class="x"><span class="term" title="a &quot;payment&quot; &lt;part&gt;">installment</span></p>')
  })
})

describe('the prompt and the merge pass', () => {
  test('the model is asked for context, zones and a glossary, and the merge keeps one of each', async () => {
    const systems: string[] = []
    const many: EvidenceRecord[] = Array.from({ length: 40 }, (_, i) => ({
      id: `git:commit:c${i}`, source: 'git', kind: 'commit', at: 1_000 + i, ref: { kind: 'commit', repo: '/r', sha: `c${i}` }, title: `commit ${i}`, text: `why ${i}: `.padEnd(300, 'x'), meta: { sha: `c${i}`, short: `c${i}` }
    }))
    const runner = {
      async complete(request: { system: string; prompt: string }) {
        systems.push(request.system)
        if (!request.prompt.includes('<<<NOTES')) return JSON.stringify({ summary: 's', glossary: [{ term: 'Installment', meaning: 'one payment', evidence: ['E1'] }] })
        return JSON.stringify({ summary: 'merged', context: { system: 'Argentum', containers: [{ name: 'Server', does: 'runs', changed: true, evidence: ['E2'] }] }, glossary: [{ term: 'Installment', meaning: 'one payment', evidence: ['E1', 'E999'] }] })
      }
    }
    const { FINDINGS_SYSTEM, synthesizeInPasses } = await import('../src/whathappened/findings.ts')
    for (const word of ['"context"', '"glossary"', '"zone"', '"crosses"', 'Glossary: 3-15']) assert.ok(FINDINGS_SYSTEM.includes(word), word)
    const f = await synthesizeInPasses(runner as never, many, [], 'Long', { budget: 3_000, maxSlices: 4 })
    assert.ok(f.passes > 1)
    assert.match(systems.at(-1)!, /One glossary: join the slices' terms/)
    assert.equal(f.context!.containers[0]!.name, 'Server')
    assert.deepEqual(f.context!.containers[0]!.evidence, ['git:commit:c1'])
    assert.deepEqual(f.glossary!.map(t => [t.term, t.evidence]), [['Installment', ['git:commit:c0']]], 'merged citations resolve; unknown ones drop')
  })
})
