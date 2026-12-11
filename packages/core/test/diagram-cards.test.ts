import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { layoutThreat } from '../src/context-diagrams.ts'
import {
  DIAGRAM_CARDS, layoutEntities, layoutFlow, layoutOptions, layoutRiskMatrix, layoutSequence, layoutStates, parseDataModelCard, parseDiagramCard, parseFlowCard, parseLifecycleCard, parseOptionsCard,
  parseRiskCard, parseSequenceCard, parseThreatCard
} from '../src/diagrams.ts'
import { sanitizeItem } from '../src/sanitize.ts'
import { DIAGRAM_KINDS } from '../src/types.ts'

describe('diagram cards a person makes', () => {
  test('every kind\'s example body reads back whole and lays out', () => {
    for (const kind of DIAGRAM_KINDS) {
      const parsed = parseDiagramCard(kind, DIAGRAM_CARDS[kind].example)
      assert.ok(parsed, `${kind} example parses`)
      assert.deepEqual(parsed.skipped, [], `${kind} example has no unread lines`)
      assert.equal(parsed.kind, kind)
      const l =
        parsed.kind === 'flow' ? layoutFlow(parsed.value)
        : parsed.kind === 'sequence' ? layoutSequence(parsed.value.steps)
        : parsed.kind === 'lifecycle' ? layoutStates(parsed.value)
        : parsed.kind === 'options' ? layoutOptions([{ id: 'c', title: 't', matrix: parsed.value, redFlag: false }])
        : parsed.kind === 'data' ? layoutEntities(parsed.value)
        : parsed.kind === 'risk' ? layoutRiskMatrix(parsed.value)
        : layoutThreat(parsed.value)
      assert.ok(l.width > 0 && l.height > 0 && Number.isFinite(l.width) && Number.isFinite(l.height), `${kind} lays out`)
    }
  })

  test('flow: parts with what they do, flows with labels; names used only in flows become parts', () => {
    const r = parseFlowCard('Parts:\n- Browser: sends the form\nAPI\nBrowser -> API: POST /signup\nAPI → Queue: job')!
    assert.deepEqual(r.value.parts.map(p => [p.name, p.does]), [['Browser', 'sends the form'], ['API', ''], ['Queue', '']])
    assert.deepEqual(r.value.flows, [{ from: 'browser', to: 'api', label: 'POST /signup' }, { from: 'api', to: 'queue', label: 'job' }])
    assert.deepEqual(r.skipped, [])
    // Partial: a half-typed flow is skipped, the rest still draws.
    const p = parseFlowCard('A -> B: ok\n -> C')!
    assert.equal(p.value.flows.length, 1)
    assert.deepEqual(p.skipped, ['-> C'])
    // Invalid: nothing flows.
    assert.equal(parseFlowCard('Just a part: no arrows here'), null)
    assert.equal(parseFlowCard(''), null)
  })

  test('sequence: a trigger and numbered steps, typed with or without numbers', () => {
    const r = parseSequenceCard('Starts when: a click\n1. Browser -> API: POST\nAPI → DB: insert\nthis is prose')!
    assert.equal(r.value.trigger, 'a click')
    assert.deepEqual(r.value.steps.map(s => [s.n, s.from, s.to, s.label]), [[1, 'Browser', 'API', 'POST'], [2, 'API', 'DB', 'insert']])
    assert.deepEqual(r.skipped, ['this is prose'])
    assert.equal(parseSequenceCard('Starts when: never\nno steps'), null)
  })

  test('lifecycle: states, start, ends and guarded transitions', () => {
    const r = parseLifecycleCard('States: Draft, Review, Done\nStarts in: Draft\nEnds in: Done, Nowhere\nDraft -> Review: submit\nReview -> Done: approve [if green]\nReview -> Review')!
    assert.deepEqual(r.value.states, ['Draft', 'Review', 'Done'])
    assert.equal(r.value.initial, 'Draft')
    assert.deepEqual(r.value.finals, ['Done'], 'an end that is not a state is dropped')
    assert.deepEqual(r.value.transitions.map(t => [t.from, t.to, t.trigger, t.guard]), [['Draft', 'Review', 'submit', undefined], ['Review', 'Done', 'approve', 'green'], ['Review', 'Review', '', undefined]])
    const p = parseLifecycleCard('Starts in: Ghost\nA -> B: go\nnonsense')!
    assert.equal(p.value.initial, undefined, 'a start that is no state is dropped')
    assert.deepEqual(p.skipped, ['nonsense'])
    assert.equal(parseLifecycleCard('States: A, B'), null, 'states alone draw nothing')
  })

  test('options: criteria, plain-dash options, the chosen one, missing cells left blank', () => {
    const r = parseOptionsCard('Compared on: Speed | Cost\n- Redis (chosen): good, fast | ok\n* Postgres: ok\nwhy we cared')!
    assert.deepEqual(r.value.criteria, ['Speed', 'Cost'])
    assert.deepEqual(r.value.options.map(o => [o.name, o.chosen]), [['Redis', true], ['Postgres', false]])
    assert.deepEqual(r.value.options[0]!.cells, [{ rating: 'good', note: 'fast' }, { rating: 'ok', note: '' }])
    assert.deepEqual(r.value.options[1]!.cells[1], { note: '' }, 'a partial row reads as not assessed')
    assert.deepEqual(r.skipped, ['why we cared'])
    assert.equal(parseOptionsCard('Compared on: Speed\n- A: good\n- B: ok'), null, 'one criterion is no matrix')
    assert.equal(parseOptionsCard('- A: good | ok\n- B: ok | ok'), null, 'no criteria line')
  })

  test('data model: entities with fields and relations, a relation to an undeclared entity adds it', () => {
    const r = parseDataModelCard('User:\n- id: uuid · key\n- 1-n -> Order: places\nOrder\n- total: money\n- n-1 → Product')!
    assert.deepEqual(r.value.map(e => e.name), ['User', 'Order', 'Product'])
    assert.deepEqual(r.value[0]!.fields, [{ name: 'id', type: 'uuid', note: 'key' }])
    assert.deepEqual(r.value[0]!.relations, [{ to: 'e2', cardinality: '1-n', label: 'places' }])
    assert.deepEqual(r.value[1]!.relations, [{ to: 'e3', cardinality: 'n-1', label: undefined }])
    const p = parseDataModelCard('- orphan: text\nUser\n- not a field')!
    assert.deepEqual(p.skipped, ['- orphan: text', '- not a field'])
    assert.equal(parseDataModelCard('- id: uuid'), null, 'fields with no entity draw nothing')
  })

  test('risk: levels in either order, kinds by prefix, a risk missing a level is unrated', () => {
    const r = parseRiskCard('- Leak: likelihood low, impact high\nLoose end: Docs: impact medium, likelihood: high\n- Outage: likelihood medium\nnot a risk')!
    assert.deepEqual(r.value.map(x => [x.title, x.kind, x.likelihood, x.impact]), [['Leak', 'risk', 'low', 'high'], ['Docs', 'loose_end', 'high', 'medium'], ['Outage', 'risk', 'medium', undefined]])
    assert.deepEqual(r.skipped, ['not a risk'])
    assert.equal(layoutRiskMatrix(r.value).unrated, 1)
    assert.equal(parseRiskCard('Leak: bad'), null)
  })

  test('threat: actor, zone, what crosses, its check and gap; no check reads as a gap', () => {
    const r = parseThreatCard('Visitor -> API: form | checked by: schema\nHook -> Worker: payload | checked by: none | gap: unsigned\nBot -> API\nrubbish')!
    assert.deepEqual(r.value.map(t => [t.actor, t.zone, t.crosses, t.check, t.gap]), [['Visitor', 'API', 'form', 'schema', ''], ['Hook', 'Worker', 'payload', 'none', 'unsigned'], ['Bot', 'API', 'input', '', '']])
    assert.deepEqual(r.skipped, ['rubbish'])
    assert.equal(layoutThreat(r.value).inputs.filter(i => i.gap).length, 2)
    assert.equal(parseThreatCard('Visitor sends a form'), null)
  })

  test('a card keeps its diagram kind through sanitizing; an unknown kind is dropped', () => {
    const card = (diagram: unknown) => sanitizeItem({ kind: 'card', title: 'Flow', body: 'A -> B', by: 'you', diagram, x: 0, y: 0, w: 400, h: 300 })
    assert.equal((card('flow') as { diagram?: string }).diagram, 'flow')
    assert.equal((card('pie') as { diagram?: string }).diagram, undefined)
    assert.equal((card('flow') as { by?: string }).by, 'you')
  })

  test("a card keeps where its drawing's parts were dragged, cleaned", () => {
    const card = (placed: unknown) => (sanitizeItem({ kind: 'card', title: 'Flow', body: 'A -> B', by: 'you', diagram: 'flow', placed, x: 0, y: 0, w: 400, h: 300 }) as { placed?: unknown }).placed
    assert.deepEqual(card({ a: { x: 10.4, y: -5 }, b: 'nope', '': { x: 1, y: 1 }, c: { x: 1e9, y: 'x' } }), { a: { x: 10, y: 0 }, c: { x: 20000, y: 0 } })
    assert.equal(card(null), undefined, 'null takes the layout back')
    assert.equal(card(['a']), undefined)
  })
})
