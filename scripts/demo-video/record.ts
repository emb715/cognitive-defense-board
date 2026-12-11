/**
 * Records the demo video's browser scenes (docs/demo-video.md) against a board server started on
 * its own data folder, e.g. `CDB_HOME=… CDB_REPO_HOME=… node packages/core/src/cli.ts serve
 * --port 4340`. Each scene is one page and one video file; waits for the model are left out of the
 * kept segments. Writes `manifest.json` next to the videos for edit.ts.
 *
 *   node scripts/demo-video/record.ts [--only scene,scene]
 *
 * It makes real model calls: explaining a change, laying out a plan, grading answers and @claude.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Locator, type Page, type BrowserContext } from 'playwright'

const BASE = process.env.DEMO_URL ?? 'http://localhost:4340'
const HOME = process.env.DEMO_HOME ?? ''
const OUT = resolve(process.env.DEMO_OUT ?? 'demo-video-out')
const SIZE = { width: 1440, height: 900 }
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]!.split(',') : null

// --- the server, from Node -------------------------------------------------------------------------

let token = ''
async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (!token) token = /name="cdb-token" content="([^"]+)"/.exec(await (await fetch(BASE)).text())![1]!
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-cdb-token': token }, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until<T>(what: string, check: () => Promise<T | undefined | null | false>, timeout = 300_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const got = await check()
    if (got) return got
    await sleep(1500)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

// --- what's drawn over the page: captions and a visible cursor -------------------------------------

const OVERLAY = `
(() => {
  const install = () => {
    if (document.getElementById('demo-caption')) return
    const style = document.createElement('style')
    style.textContent = \`
      #demo-caption { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483647;
        max-width: 1000px; padding: 12px 22px; border-radius: 12px; background: rgba(12,13,16,.88); color: #fff;
        font: 600 22px/1.35 ui-sans-serif, system-ui, -apple-system, sans-serif; text-align: center;
        box-shadow: 0 8px 30px rgba(0,0,0,.35); pointer-events: none; transition: opacity .25s, bottom .2s; }
      #demo-caption:empty { opacity: 0; }
      #demo-cursor { position: fixed; z-index: 2147483646; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%;
        background: rgba(255,214,77,.35); border: 2px solid rgba(255,214,77,.95); pointer-events: none; transition: transform .12s; }
      #demo-cursor.down { transform: scale(.7); background: rgba(255,214,77,.7); }\`
    document.head.appendChild(style)
    const caption = Object.assign(document.createElement('div'), { id: 'demo-caption' })
    const cursor = Object.assign(document.createElement('div'), { id: 'demo-cursor' })
    cursor.style.left = '-40px'
    document.body.append(caption, cursor)
    addEventListener('mousemove', e => { cursor.style.left = e.clientX + 'px'; cursor.style.top = e.clientY + 'px' }, true)
    addEventListener('mousedown', () => cursor.classList.add('down'), true)
    addEventListener('mouseup', () => cursor.classList.remove('down'), true)
    window.__caption = text => { caption.innerHTML = text; place() }
    // Keep the caption clear of the app's floating bars (the tour's controls, the board tools): when one
    // sits under it, the caption rises above it.
    const place = () => {
      const box = caption.getBoundingClientRect()
      let lift = 28
      for (const el of document.querySelectorAll('.bar[data-floating], .tour-bar, [role="toolbar"]')) {
        const r = el.getBoundingClientRect()
        if (!r.width || r.top < innerHeight - 200 || r.right < box.left || r.left > box.right) continue
        lift = Math.max(lift, innerHeight - r.top + 14)
      }
      caption.style.bottom = lift + 'px'
    }
    setInterval(place, 150)
  }
  if (document.body) install(); else addEventListener('DOMContentLoaded', install)
})()`

declare global {
  interface Window {
    __caption: (text: string) => void
  }
}

// --- a scene: one page, its video, the parts of it to keep -----------------------------------------

type Segment = [number, number]
type SceneRecord = { name: string; file: string; segments: Segment[] }
const manifest: SceneRecord[] = []

class Scene {
  segments: Segment[] = []
  private from: number | null = null
  private t0 = Date.now()
  readonly name: string
  readonly page: Page
  constructor(name: string, page: Page) {
    this.name = name
    this.page = page
  }
  /** Start keeping what follows. */
  on() {
    if (this.from === null) this.from = Date.now() - this.t0
  }
  /** Stop keeping: a wait the viewer doesn't need to watch. */
  off() {
    if (this.from !== null) this.segments.push([this.from, Date.now() - this.t0])
    this.from = null
  }
  async caption(html: string) {
    // A page made with setContent never ran the init script: install the overlay first.
    if (!(await this.page.evaluate(() => Boolean(document.getElementById('demo-caption'))))) await this.page.evaluate(OVERLAY)
    await this.page.evaluate(text => window.__caption(text), html)
  }
  async hold(ms: number) {
    await this.page.waitForTimeout(ms)
  }
  /** Move the cursor to an element as a person would, then click it. */
  async click(target: Locator, options: { hold?: number; at?: { x: number; y: number } } = {}) {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    const x = box.x + (options.at?.x ?? box.width / 2)
    const y = box.y + (options.at?.y ?? box.height / 2)
    await this.page.mouse.move(x, y, { steps: 24 })
    await this.page.waitForTimeout(250)
    await this.page.mouse.click(x, y)
    await this.page.waitForTimeout(options.hold ?? 600)
  }
  async hover(target: Locator, hold = 1500) {
    const box = (await target.boundingBox())!
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 })
    await this.page.waitForTimeout(hold)
  }
  async type(text: string, delay = 45) {
    await this.page.keyboard.type(text, { delay })
  }
}

let context: BrowserContext
async function scene(name: string, run: (s: Scene) => Promise<void>) {
  if (only && !only.includes(name)) return
  console.log(`scene ${name}`)
  const page = await context.newPage()
  const s = new Scene(name, page)
  let failed = false
  try {
    await run(s)
    s.off()
  } catch (error) {
    // One scene going wrong shouldn't cost the others: say which, and carry on.
    failed = true
    console.error(`scene ${name} failed:`, error instanceof Error ? error.message.split('\n').slice(0, 12).join('\n') : error)
  } finally {
    const video = page.video()
    await page.close()
    const file = join(OUT, `${name}.webm`)
    await video?.saveAs(file)
    await video?.delete()
    if (!failed) manifest.push({ name, file, segments: s.segments })
    writeFileSync(join(OUT, `manifest${only ? `-${only.join('-')}` : ''}.json`), JSON.stringify(manifest, null, 2))
  }
}

/** Open a board, fitted, with the side panel open on a tab (or closed). */
async function openBoard(s: Scene, board: string, panel: string | null) {
  await s.page.goto(`${BASE}/#/board/${board}`)
  await s.page.locator('.react-flow__node').first().waitFor()
  await s.page.waitForTimeout(800)
  const isOpen = await s.page.locator('.panel').count()
  if (panel === null && isOpen) await s.page.getByRole('button', { name: /^Panel/ }).click()
  if (panel !== null) {
    if (!isOpen) await s.page.getByRole('button', { name: /^Panel/ }).click()
    await s.page.getByRole('tab', { name: new RegExp(`^${panel}`) }).click()
  }
  await s.page.waitForTimeout(400)
}

function card(title: string, subtitle: string, small = '') {
  return `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#111318;color:#eceef2;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif">
  <div style="text-align:center;max-width:1000px">
    <div style="font-size:64px;font-weight:700;letter-spacing:-.02em">${title}</div>
    <div style="margin-top:18px;font-size:30px;color:#b4b9c3">${subtitle}</div>
    ${small ? `<div style="margin-top:40px;font:500 24px ui-monospace,Menlo,monospace;color:#7ea0ff">${small}</div>` : ''}
  </div></body></html>`
}

/** A terminal in Claude Code's style that types the prompt, shows the tool calls, then the answer. */
function terminalPage(run: { prompt: string; tools: string[]; answer: string }) {
  const data = JSON.stringify(run).replace(/</g, '\\u003c')
  return `<!doctype html><html><body style="margin:0;height:100vh;background:#0d0e11;display:flex;justify-content:center;align-items:flex-start;padding-top:48px;box-sizing:border-box;font:17px/1.55 ui-monospace,'SF Mono',Menlo,monospace;color:#e6e6e6">
  <div style="width:1180px;height:700px;border-radius:12px;background:#16171b;box-shadow:0 20px 60px rgba(0,0,0,.5);overflow:hidden;display:flex;flex-direction:column">
    <div style="height:38px;display:flex;align-items:center;gap:8px;padding:0 14px;background:#1f2025;color:#8a8f98;font-size:13px">
      <span style="width:12px;height:12px;border-radius:50%;background:#ff5f57"></span><span style="width:12px;height:12px;border-radius:50%;background:#febc2e"></span><span style="width:12px;height:12px;border-radius:50%;background:#28c840"></span>
      <span style="margin-left:12px">claude</span></div>
    <div id="out" style="flex:1;padding:22px 28px;overflow:hidden;white-space:pre-wrap"></div>
  </div>
  <script>
  const run = ${data}
  const out = document.getElementById('out')
  const line = (html, color) => { const d = document.createElement('div'); if (color) d.style.color = color; d.innerHTML = html; out.appendChild(d); out.scrollTop = out.scrollHeight; return d }
  const esc = t => t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
  const wait = ms => new Promise(r => setTimeout(r, ms))
  window.play = async () => {
    const p = line('<span style="color:#d97757">&gt;</span> ')
    for (const ch of run.prompt) { p.innerHTML += esc(ch); await wait(38) }
    await wait(700)
    line('&nbsp;')
    for (const t of run.tools) { line('<span style="color:#28c840">●</span> ' + esc(t), '#b8bcc4'); await wait(900) }
    line('&nbsp;')
    // The answer's light Markdown (bold, code, bullets), revealed a line at a time as it streams in.
    const md = t => esc(t).replace(/\\*\\*([^*]+)\\*\\*/g, '<b style="color:#fff">$1</b>').replace(/\\*([^*]+)\\*/g, '<i style="color:#c9cdd4">$1</i>').replace(/\`([^\`]+)\`/g, '<span style="color:#e5c07b">$1</span>').replace(/^(\\s*)[-*] /, '$1• ')
    for (const text of run.answer.split('\\n')) { line(md(text) || '&nbsp;'); await wait(text.trim() ? 260 : 120) }
    window.done = true
  }
  </script></body></html>`
}

// --- setup -------------------------------------------------------------------------------------------

/**
 * The data folder as a new user's: no boards and no changes, and the demo repo (a copy, with the
 * change on its own branch) where the repo picker looks, in `projects/` under CDB_REPO_HOME.
 */
async function setup() {
  const { board, change } = await api<{ board: string; change: string }>('/demo', 'POST', {})
  const repo = join(HOME, 'projects', 'refunds')
  rmSync(repo, { recursive: true, force: true })
  mkdirSync(join(HOME, 'projects'), { recursive: true })
  execFileSync('git', ['clone', '-q', join(HOME, 'demo', 'refunds'), repo])
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]).toString().trim()
  const base = git('rev-list', '--max-parents=0', 'HEAD')
  git('remote', 'remove', 'origin')
  git('checkout', '-q', '-b', 'refund-reasons')
  git('branch', '-f', 'main', base)
  await api(`/boards/${board}`, 'DELETE')
  await api(`/changes/${change}`, 'DELETE')
  await api('/repos?refresh=1')
}

// --- the scenes ----------------------------------------------------------------------------------------

async function main() {
  if (!HOME || !existsSync(HOME)) throw new Error('Set DEMO_HOME to the server\'s CDB_HOME folder.')
  if (!only) rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch()
  context = await browser.newContext({ viewport: SIZE, recordVideo: { dir: join(OUT, 'raw'), size: SIZE }, colorScheme: 'dark', deviceScaleFactor: 1 })
  await context.addInitScript(OVERLAY)

  const boards = await api<{ boards: Array<{ id: string; name: string }> }>('/boards')
  if (!only || only.includes('explain')) {
    if (boards.boards.length) throw new Error('Start from an empty data folder: the explain scene begins on the home screen.')
    await setup()
  }

  await scene('title', async s => {
    await s.page.setContent(card('Cognitive Defense Board', 'Explain and defend a change with the code closed.'))
    s.on()
    await s.hold(5000)
  })

  // 2–3: from the home screen to an explained board.
  await scene('explain', async s => {
    await s.page.goto(BASE)
    await s.page.getByText('Nothing here yet').waitFor()
    s.on()
    await s.caption('You merged it. Can you explain it without opening the code?')
    await s.hold(2500)
    await s.click(s.page.getByRole('button', { name: 'New', exact: true }))
    await s.caption('Paste a PR link, a branch or a commit range.')
    await s.click(s.page.getByRole('menuitem', { name: /Explain a change/ }))
    await s.page.getByPlaceholder(/owner\/repo/).click()
    await s.type('refund-reasons', 70)
    await s.page.locator('.field-note').waitFor({ timeout: 15_000 }).catch(() => {})
    const repoSelect = s.page.locator('select.field').first()
    const options = await repoSelect.locator('option').allTextContents()
    const refunds = options.find(o => o.startsWith('refunds'))
    if (refunds) {
      await s.hover(repoSelect, 400)
      await repoSelect.selectOption({ label: refunds })
    }
    await s.hold(1500)
    await s.caption('One model call turns the evidence into a board. Every card cites its source.')
    await s.click(s.page.getByRole('button', { name: 'Collect and explain' }))
    await s.hold(5000)
    s.off()
    await s.page.waitForURL(/#\/board\//, { timeout: 600_000 })
    await s.page.locator('.react-flow__node').first().waitFor()
    await s.page.waitForTimeout(1500)
    s.on()
    await s.caption('The board explains the change: what it does, how, why, and what could go wrong.')
    await s.hold(5000)
  })

  // The rest happens on the demo board, which shows every component.
  const demo = await api<{ board: string; change: string }>('/demo', 'POST', {})

  await scene('summary', async s => {
    await openBoard(s, demo.board, 'Summary')
    s.on()
    await s.caption('Start with the Summary: the change in short, and a link to every section.')
    await s.hold(3500)
    await s.click(s.page.locator('.panel .menu-item', { hasText: 'Decisions' }), { hold: 2500 })
    await s.click(s.page.locator('.panel .menu-item', { hasText: 'Sequences' }), { hold: 2500 })
  })

  await scene('tour', async s => {
    await openBoard(s, demo.board, null)
    s.on()
    await s.caption('Tour walks the board in order.')
    await s.click(s.page.getByRole('button', { name: 'Tour', exact: true }), { hold: 2200 })
    for (let i = 0; i < 3; i++) await s.click(s.page.locator('.tour-bar').getByRole('button', { name: 'Next', exact: true }), { hold: 2200 })
    await s.page.keyboard.press('Escape')
  })

  await scene('diagrams', async s => {
    await openBoard(s, demo.board, 'Summary')
    s.on()
    await s.caption('Diagrams drawn from the change itself.')
    for (const section of ['Change map', 'Decisions', 'Risks, loose ends and follow-ups', 'Data structures']) {
      await s.click(s.page.locator('.panel .menu-item', { hasText: section }), { hold: 2300 })
    }
    await s.caption('Hover any source to see the code, commit or comment behind it.')
    const cite = s.page.locator('.react-flow__node .cite:not([data-inferred]):not([data-more])').filter({ visible: true }).first()
    await s.hover(cite, 2800)
    await s.page.mouse.move(700, 450, { steps: 10 })
    await s.caption('Filter to one area; the rest dims.')
    const areas = s.page.locator('.filter-bar select').first()
    await s.hover(areas, 500)
    const area = (await areas.locator('option').allTextContents())[1]
    if (area) await areas.selectOption({ label: area })
    await s.hold(2500)
    await areas.selectOption({ index: 0 })
    await s.hold(800)
  })

  await scene('test', async s => {
    await openBoard(s, demo.board, 'Readiness')
    s.on()
    await s.caption('Test yourself. The board’s answers hide.')
    await s.click(s.page.locator('.panel').getByRole('button', { name: 'Test yourself' }), { hold: 1500 })
    await s.page.locator('.question-prompt').first().waitFor()
    await s.caption('Answer as you would at a whiteboard. Graded on reasons, not recall.')
    await s.hold(2500)
    await s.click(s.page.getByLabel('Your answer'))
    await s.type(vagueAnswer(await s.page.locator('.question-prompt').first().innerText()), 35)
    await s.click(s.page.getByRole('button', { name: 'Answer', exact: true }))
    s.off()
    await s.page.locator('.grade, [class*="grade"]').first().waitFor({ timeout: 180_000 })
    await s.page.waitForTimeout(500)
    s.on()
    await s.caption('A vague answer gets a sharper follow-up.')
    await s.hold(4500)
    const followUp = s.page.getByRole('button', { name: 'Answer the follow-up' })
    if (await followUp.count()) {
      await s.click(followUp, { hold: 1200 })
      await s.click(s.page.getByLabel('Your answer'))
      await s.type(goodAnswer(await s.page.locator('.question-prompt').allInnerTexts()), 25)
      await s.click(s.page.getByRole('button', { name: 'Answer', exact: true }))
      s.off()
      await s.page.locator('.grade, [class*="grade"]').first().waitFor({ timeout: 180_000 })
      await s.page.waitForTimeout(500)
      s.on()
      await s.hold(4500)
    }
    await s.page.keyboard.press('Escape')
    await s.hold(1500)
  })

  await scene('brief', async s => {
    await openBoard(s, demo.board, 'Readiness')
    s.on()
    await s.caption('Readiness shows where you’re solid, on the board and in the brief.')
    await s.hold(3500)
    await s.click(s.page.locator('.panel').getByRole('button', { name: 'Open the brief' }), { hold: 2500 })
    await s.caption('The brief: what you said, what you missed, and the evidence to re-read.')
    for (let i = 0; i < 4; i++) {
      await s.page.mouse.wheel(0, 500)
      await s.hold(1300)
    }
  })

  let pinThread = ''
  await scene('comment', async s => {
    await openBoard(s, demo.board, 'Summary')
    await s.page.locator('.panel .menu-item', { hasText: 'Before and after' }).click()
    await s.page.waitForTimeout(1200)
    await s.page.getByRole('button', { name: /^Panel/ }).click()
    await s.page.waitForTimeout(600)
    s.on()
    await s.caption('Drop a comment anywhere: press C, click a spot.')
    await s.hold(1500)
    await s.page.keyboard.press('c')
    await s.hold(600)
    const frame = s.page.locator('.react-flow__node', { has: s.page.locator('.frame-title-text', { hasText: 'Before and after' }) }).first()
    const box = (await frame.boundingBox())!
    await s.click(s.page.locator('.react-flow__pane'), { at: { x: Math.min(box.x + box.width + 40, SIZE.width - 80), y: Math.max(box.y + 140, 140) } })
    await s.type('@claude which cards are closest to this spot, and what is missing from them?', 30)
    await s.caption('Mention @claude: it reads the cards around the pin and the code.')
    await s.click(s.page.getByRole('dialog', { name: 'New comment pin' }).getByRole('button', { name: 'Comment', exact: true }))
    await s.hold(1500)
    s.off()
    const threads = await until('the pin thread', async () => (await api<{ threads: any[] }>(`/boards/${demo.board}/comments?resolved=all`)).threads.find(t => t.pin))
    pinThread = threads.id
    await until('Claude’s reply', async () => (await api<{ threads: any[] }>(`/boards/${demo.board}/comments?resolved=all`)).threads.find(t => t.id === pinThread && t.comments.some((c: any) => c.author === 'claude')))
    // Posting the comment may already have opened the panel on Comments.
    if (!(await s.page.locator('.panel-dock').count())) await s.page.getByRole('button', { name: /^Panel/ }).click()
    await s.page.getByRole('tab', { name: /^Comments/ }).click()
    await s.page.waitForTimeout(1000)
    s.on()
    await s.caption('Claude answers in the thread.')
    await s.hold(3000)
    for (let i = 0; i < 3; i++) {
      await s.page.getByRole('complementary', { name: 'Side panel' }).hover()
      await s.page.mouse.wheel(0, 350)
      await s.hold(1400)
    }
  })

  await scene('suggestions', async s => {
    await openBoard(s, demo.board, 'Suggestions')
    s.on()
    await s.caption('Claude never edits the board. It suggests; you accept or skip each change.')
    await s.hold(3000)
    await s.click(s.page.locator('.panel').getByRole('button', { name: 'Accept', exact: true }).first(), { hold: 2500 })
    const back = s.page.locator('.panel').getByRole('button', { name: /Take back/ }).first()
    if (await back.count()) {
      await s.caption('Changed your mind? Take it back.')
      await s.click(back, { hold: 2000 })
    }
  })

  await scene('plan', async s => {
    await openBoard(s, demo.board, null)
    s.on()
    await s.caption('Plans too: describe one, and Claude lays it out as a route.')
    await s.click(s.page.getByRole('button', { name: 'New', exact: true }))
    await s.click(s.page.getByRole('menuitem', { name: /Board from a plan/ }))
    await s.page.getByLabel('Plan description').click()
    await s.type('Move refund requests from memory to a database table: add the table and a migration, switch the store, backfill open requests, then remove the in-memory map.', 18)
    await s.click(s.page.getByText('Route (steps in order)'))
    await s.click(s.page.getByRole('button', { name: 'Lay it out' }), { hold: 1500 })
    s.off()
    await s.page.waitForURL(u => !u.hash.includes(demo.board) && /#\/board\//.test(u.hash), { timeout: 300_000 })
    await s.page.locator('.react-flow__node').first().waitFor()
    await s.page.waitForTimeout(1500)
    s.on()
    await s.caption('Run the route: agents work each stop in order, then write a brief.')
    await s.hover(s.page.getByRole('button', { name: 'Run the route' }), 3500)
  })

  // Claude Code reading the same board through MCP: a real run's output (terminal.ts), replayed.
  const transcript = process.env.DEMO_TERMINAL
  if (transcript && existsSync(transcript)) {
    await scene('terminal', async s => {
      const run = JSON.parse(readFileSync(transcript, 'utf8')) as { prompt: string; tools: string[]; answer: string }
      await s.page.setContent(terminalPage(run))
      s.on()
      await s.caption('The same board from Claude Code or Claude Desktop, through MCP.')
      await s.page.evaluate(() => (window as any).play())
      await s.page.waitForFunction(() => (window as any).done === true, null, { timeout: 120_000 })
      await s.hold(3500)
    })
  }

  // Title cards for the short clips.
  for (const [name, title, subtitle] of [
    ['card-explain', 'Explain a change', 'Turn a PR into a board'],
    ['card-board', 'Read a big board', 'Find your way around'],
    ['card-test', 'Test yourself', 'Can you explain it with the code closed?'],
    ['card-comment', 'Comment and ask Claude', 'Ask about any spot on the board'],
    ['card-plan', 'Plan boards', 'From a plan to a route']
  ] as const) {
    await scene(name, async s => {
      await s.page.setContent(card(title, subtitle))
      s.on()
      await s.hold(2500)
    })
  }

  await scene('end', async s => {
    await s.page.setContent(card('Try it on the demo board', 'New → Load the demo board, or:', 'npm run kitchensink'))
    s.on()
    await s.hold(5000)
  })

  await context.close()
  await browser.close()
  console.log(`Wrote ${manifest.length} scenes to ${OUT}`)
}

// --- the drill's answers -----------------------------------------------------------------------------

/** A first answer that is right in spirit but thin, so the grader asks for more. */
function vagueAnswer(question: string): string {
  if (/409|422|status/i.test(question)) return 'Because 409 felt like the right code for it.'
  if (/fail|wrong|break/i.test(question)) return 'It returns an error.'
  if (/why|instead|rather/i.test(question)) return 'It seemed simpler that way.'
  return 'It checks the refund and saves it.'
}

/** A better answer for the follow-up, from what the demo change actually does. */
function goodAnswer(prompts: string[]): string {
  const q = prompts.join(' ')
  if (/409|422|status/i.test(q))
    return '409 because the request itself is well formed; it conflicts with the order’s state (not paid, already refunded, or past the 30-day window). 422 would mean the body is malformed. The reason comes back with the 409 so the customer knows which rule refused them.'
  if (/twice|same|duplicate|again/i.test(q))
    return 'saveRequest keeps one request per order and returns the existing one, so a second request does not create a duplicate. The route still queues the event again, which is a known gap.'
  return 'canRefund now returns a RefundBlock reason (NotPaid, AlreadyRefunded, WindowClosed) instead of a boolean, because the API has to tell the customer which rule refused them. A boolean wrapper stays for billing. Requests are kept one per order and the worker notifies the customer.'
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
