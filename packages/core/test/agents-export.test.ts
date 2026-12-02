import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Jobs } from '../src/agents/jobs.ts'
import { askAbout, handToClaude, routeStops, runRoute, suggestGroups, type Deps } from '../src/agents/ops.ts'
import { AgentStopped, Semaphore, type AgentRunner } from '../src/agents/runner.ts'
import { EvidenceStore } from '../src/evidence/store.ts'
import { toCsv, toHtml, toMarkdown } from '../src/export.ts'
import type { ModelRunner } from '../src/model.ts'
import { freshStore, note } from './helpers.ts'

function setup(agents: AgentRunner, model: ModelRunner = { complete: async () => 'Brief text' }) {
  const { store } = freshStore()
  const evidence = new EvidenceStore(store.db)
  const deps: Deps = { boards: store, evidence, agents, model }
  const board = store.createBoard({ name: 'Launch' }, [
    { id: 'g1', kind: 'group', title: 'Prepare', step: 1, x: 0, y: 0, w: 480, h: 320 },
    { id: 'a1', kind: 'action', text: 'Draft release notes', group: 'g1', x: 24, y: 60, w: 200, h: 120 },
    { id: 'a2', kind: 'action', text: 'List breaking changes', group: 'g1', x: 248, y: 60, w: 200, h: 120 },
    { id: 'g2', kind: 'group', title: 'Ship', step: 2, x: 700, y: 0, w: 480, h: 320 },
    { id: 'a3', kind: 'action', text: 'Write the announcement', group: 'g2', x: 724, y: 60, w: 200, h: 120 },
    { id: 'n1', ...note('loose idea', 0, 600) },
    { id: 'n2', ...note('another idea', 300, 600) }
  ])
  return { deps, board, store }
}

const echoAgent = (prompts: string[] = []): AgentRunner => ({
  async run(request) {
    prompts.push(request.prompt)
    const item = /<<<ITEM\n([\s\S]*?)\nITEM>>>/.exec(request.prompt)?.[1] ?? 'answer'
    return { text: `HEADLINE: Done: ${item}\nThe work for ${item}.`, toolCalls: 2, tools: ['WebSearch'], sources: ['https://example.com/a'] }
  }
})

describe('hand to Claude', () => {
  test('delivers a card beside the note, linked to it, and marks progress outside the undo stack', async () => {
    const { deps, board, store } = setup(echoAgent())
    const result = await handToClaude(deps, board.id, 'a1')
    const card = result.board.items.find(i => i.kind === 'card')!
    assert.ok(card.kind === 'card')
    assert.equal(card.for, 'a1')
    assert.equal(card.title, 'Done: Draft release notes')
    assert.match(card.body, /Sources:\n- https:\/\/example.com\/a/)
    assert.equal(card.group, 'g1')
    const a1 = result.board.items.find(i => i.id === 'a1')!
    assert.ok(a1.kind === 'action' && a1.progress?.state === 'done')
    store.undo(board.id)
    assert.ok(!store.getBoard(board.id).items.some(i => i.kind === 'card'), 'one undo takes the result back')
  })

  test('a failing agent marks the note failed and says why', async () => {
    const { deps, board } = setup({ run: async () => { throw new AgentStopped('Stopped: it reached 24 tool calls.') } })
    await assert.rejects(handToClaude(deps, board.id, 'a1'), /24 tool calls/)
    const a1 = deps.boards.getBoard(board.id).items.find(i => i.id === 'a1')!
    assert.ok(a1.kind === 'action' && a1.progress?.state === 'failed' && /24 tool calls/.test(a1.progress.detail ?? ''))
  })

  test('a board with no change behind it gives the agent no folder to read', async () => {
    let cwd: string | undefined = 'unset'
    const { deps, board } = setup({ run: async r => ((cwd = r.cwd), { text: 'HEADLINE: x\ny', toolCalls: 0, tools: [], sources: [] }) })
    await handToClaude(deps, board.id, 'a1')
    assert.equal(cwd, undefined)
  })
})

describe('ask about this', () => {
  test('answers beside the selection, with the question on the card', async () => {
    const prompts: string[] = []
    const { deps, board } = setup(echoAgent(prompts))
    const result = await askAbout(deps, board.id, 'What is missing?', ['n1', 'n2'])
    const card = result.board.items.find(i => i.kind === 'card')!
    assert.ok(card.kind === 'card' && card.role === 'answer' && card.body.startsWith('Q: What is missing?'))
    assert.match(prompts[0]!, /\[n1\] loose idea/)
    assert.doesNotMatch(prompts[0]!, /Draft release notes/, 'only the selection is sent')
  })
})

describe('grouping suggestions', () => {
  test('arrive as proposals with reasons; unknown ids and one-note groups are dropped', async () => {
    const model: ModelRunner = {
      complete: async () =>
        JSON.stringify({
          groups: [{ title: 'Ideas', notes: ['n1', 'n2', 'ghost'], reason: 'Both are ideas' }, { title: 'Solo', notes: ['n1'], reason: 'x' }],
          actions: [{ text: 'Pick one idea', reason: 'They compete' }]
        })
    }
    const { deps, board, store } = setup(echoAgent(), model)
    const proposal = await suggestGroups(deps, board.id)
    assert.equal(proposal.from, 'grouping')
    assert.deepEqual(proposal.items.map(i => i.payload.kind), ['group', 'action'])
    assert.deepEqual(proposal.items[0]!.payload.kind === 'group' && proposal.items[0]!.payload.notes, ['n1', 'n2'])
    assert.equal(store.getBoard(board.id).items.length, board.items.length, 'nothing changed until accepted')
  })
})

describe('run the route', () => {
  test('stops in step order, each with its open action items', () => {
    const { board } = setup(echoAgent())
    assert.deepEqual(routeStops(board).map(s => [s.title, s.notes.map(n => n.id)]), [['Prepare', ['a1', 'a2']], ['Ship', ['a3']]])
  })

  test('hands each stop what earlier stops delivered, then writes one brief', async () => {
    const prompts: string[] = []
    const { deps, board } = setup(echoAgent(prompts))
    const seen: string[] = []
    const result = await runRoute(deps, board.id, { onProgress: p => seen.push(`${p.stop}/${p.stops} ${p.label}`) })
    assert.deepEqual(seen, ['1/2 Prepare', '2/2 Ship'])
    assert.equal(result.delivered, 3)
    const shipPrompt = prompts.find(p => p.includes('<<<ITEM\nWrite the announcement'))!
    assert.match(shipPrompt, /What earlier stops delivered:\n- Draft release notes: Done: Draft release notes/)
    const cards = result.board.items.filter(i => i.kind === 'card')
    assert.equal(cards.filter(c => c.kind === 'card' && c.role === 'brief').length, 1)
    assert.equal(cards.length, 4)
    // Already delivered: a second run finds nothing left to do.
    await assert.rejects(runRoute(deps, board.id), /Nothing on the route/)
  })

  test('a stopped run delivers no more stops', async () => {
    const controller = new AbortController()
    const { deps, board } = setup({
      async run(r) {
        controller.abort()
        if (r.signal?.aborted) throw new AgentStopped('Stopped: you stopped it.')
        return { text: 'HEADLINE: x\ny', toolCalls: 0, tools: [], sources: [] }
      }
    })
    const result = await runRoute(deps, board.id, { signal: controller.signal })
    assert.equal(result.delivered, 0)
  })
})

describe('limits', () => {
  test('a semaphore of three never runs a fourth at once', async () => {
    const gate = new Semaphore(3)
    let active = 0
    let peak = 0
    await Promise.all(
      Array.from({ length: 8 }, () =>
        gate.use(async () => {
          active += 1
          peak = Math.max(peak, active)
          await new Promise(r => setTimeout(r, 5))
          active -= 1
        })
      )
    )
    assert.equal(peak, 3)
  })

  test('jobs run in the background, report, and stop', async () => {
    let changes = 0
    const jobs = new Jobs(() => (changes += 1))
    const done = jobs.start('hand', 'Hand to Claude', { board: 'b' }, async () => 'ok')
    const slow = jobs.start('route', 'Run the route', { board: 'b' }, ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))))
    await new Promise(r => setTimeout(r, 5))
    assert.equal(jobs.list({ board: 'b' }).find(j => j.id === done.id)!.state, 'done')
    assert.ok(jobs.running('route', { board: 'b' }))
    assert.equal(jobs.stop(slow.id), true)
    await new Promise(r => setTimeout(r, 5))
    assert.equal(jobs.list().find(j => j.id === slow.id)!.state, 'stopped')
    assert.ok(changes >= 4)
  })
})

describe('export', () => {
  const board = () => {
    const { store } = freshStore()
    return store.createBoard({ name: 'What happened: <Quests>' }, [
      { id: 'g', kind: 'group', title: 'Decisions', x: 0, y: 0, w: 800, h: 400 },
      { id: 'c1', kind: 'card', title: 'Reuse v0 tables', body: 'Decided: no new tables\nWhy: <script>alert(1)</script>', by: 'claude', role: 'decision', evidence: ['e1'], status: 'shaky', group: 'g', x: 24, y: 60, w: 340, h: 200 },
      { id: 'c2', kind: 'card', title: 'Guess', body: 'unsupported', by: 'claude', role: 'risk', group: 'g', x: 400, y: 60, w: 340, h: 200 },
      { id: 'a', kind: 'action', text: '=HYPERLINK("x")', owner: 'Eze', due: 'Fri', done: true, x: 0, y: 600, w: 200, h: 120 },
      { id: 'r', kind: 'card', title: 'Result', body: 'done, "quoted"', by: 'agent', for: 'a', x: 300, y: 600, w: 320, h: 220 }
    ])
  }
  const evidence = [{ id: 'e1', source: 'github' as const, kind: 'pr' as const, at: 1, ref: { kind: 'github' as const, url: 'https://github.com/o/r/pull/298', repo: 'o/r', number: 298 }, title: '#298', text: '', meta: {} }]

  test('Markdown: sections, checkboxes, results as quotes, citations and inferred labels', () => {
    const md = toMarkdown(board(), evidence)
    assert.match(md, /^# What happened: <Quests>/)
    assert.match(md, /- \[x\] =HYPERLINK\("x"\) \(@Eze, due Fri\)/)
    assert.match(md, /> \*\*Result\*\*/)
    assert.match(md, /### Reuse v0 tables · Shaky/)
    assert.match(md, /_Evidence:_ \[#298\]\(https:\/\/github\.com\/o\/r\/pull\/298\)/)
    assert.match(md, /### Guess\n\nunsupported\n\n_Evidence: inferred_/)
  })

  test('CSV: quoted cells, no formulas, results and evidence columns', () => {
    const csv = toCsv(board(), evidence)
    const [header] = csv.split('\r\n')
    assert.equal(header, 'section,kind,text,owner,due,done,result,evidence,status')
    assert.match(csv, /,action,"'=HYPERLINK\(""x""\)",Eze,Fri,yes,"Result: done, ""quoted""",,/)
    assert.match(csv, /Decisions,decision,"Reuse v0 tables\nDecided: no new tables/)
    assert.match(csv, /,https:\/\/github\.com\/o\/r\/pull\/298,Shaky/)
    assert.match(csv, /Decisions,risk,"Guess\nunsupported",,,,,inferred,/)
  })

  test('HTML: one escaped page, no scripts, links only to https', () => {
    const html = toHtml(board(), evidence)
    assert.match(html, /^<!doctype html>/)
    assert.ok(!html.includes('<script>'), 'card text is escaped')
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.match(html, /<title>What happened: &lt;Quests&gt;<\/title>/)
    assert.match(html, /<a href="https:\/\/github\.com\/o\/r\/pull\/298" rel="noreferrer noopener">#298<\/a>/)
    assert.match(html, /<span class="inferred">inferred<\/span>/)
    assert.match(html, /<article class="card shaky">/)
    assert.match(html, /default-src 'none'/)
  })
})

describe('agent guard rails', () => {
  test('file tools stay inside the agent\'s folder', async () => {
    const { insideFolder } = await import('../src/agents/runner.ts')
    const { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const root = mkdtempSync(join(tmpdir(), 'cdb-guard-'))
    mkdirSync(join(root, 'server'))
    writeFileSync(join(root, 'server/a.rs'), 'fn a() {}')
    symlinkSync('/etc', join(root, 'escape'))
    assert.equal(insideFolder('Read', { file_path: join(root, 'server/a.rs') }, root), true)
    assert.equal(insideFolder('Read', { file_path: 'server/a.rs' }, root), true)
    assert.equal(insideFolder('Grep', { pattern: 'x' }, root), true, 'no path means the folder itself')
    assert.equal(insideFolder('Read', { file_path: '/Users/someone/.ssh/id_rsa' }, root), false)
    assert.equal(insideFolder('Read', { file_path: '../../etc/passwd' }, root), false)
    assert.equal(insideFolder('Read', { file_path: join(root, 'escape/passwd') }, root), false, 'a symlink out of the folder is outside')
    assert.equal(insideFolder('Grep', { pattern: 'x', path: '/' }, root), false)
    assert.equal(insideFolder('Glob', { pattern: '/etc/**' }, root), false)
    assert.equal(insideFolder('Glob', { pattern: '../**/*.db' }, root), false)
    assert.equal(insideFolder('Read', { file_path: join(root, 'server/a.rs') }, undefined), false, 'no folder, no file tools')
    assert.equal(insideFolder('WebSearch', { query: 'x' }, undefined), true)
  })

  test('a stopped route writes no brief', async () => {
    let briefs = 0
    const controller = new AbortController()
    const { deps, board } = setup(
      { async run() { controller.abort(); throw new AgentStopped('Stopped: you stopped it.') } },
      { complete: async () => { briefs += 1; return 'Brief' } }
    )
    const result = await runRoute(deps, board.id, { signal: controller.signal })
    assert.equal(briefs, 0)
    assert.ok(!result.board.items.some(i => i.kind === 'card' && i.role === 'brief'))
  })
})
