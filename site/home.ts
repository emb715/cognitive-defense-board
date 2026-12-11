/**
 * The home page: a small working board you can use (drag, hover a source, test yourself), a scroll
 * story that plays the tour chapter by chapter, the clips as a reel, and how to try it.
 * The board is the demo change (refunds that say why); its code snippets are the demo repo's own.
 */

export type StoryChapter = { scene: string; at: number; until?: number; kicker: string; title: string; body: string; clip?: string }
type Clip = { id: string; title: string; summary: string; src: string; image: string | null; length: string | null; tag?: string }

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** What a citation points to: a file, a line, and the lines around it. */
const SOURCES: Record<string, { label: string; where: string; line: number; code: string }> = {
  pr: {
    label: '#12',
    where: 'PR #12 · Refunds say why',
    line: 0,
    code: 'Refusals carry a reason now (NotPaid, AlreadyRefunded,\nWindowClosed) so support stops guessing from a bare 403.'
  },
  core: {
    label: 'f916d17',
    where: 'core/refunds.ts',
    line: 9,
    code: `export function refundBlock(order: Order, now: number): RefundBlock | null {
  if (!order.paid) return 'NotPaid'
  if (order.refunded) return 'AlreadyRefunded'
  if (now - order.paidAt > WINDOW_DAYS * 86_400_000) return 'WindowClosed'
  return null
}`
  },
  api: {
    label: 'api/routes/refunds.ts:6',
    where: 'api/routes/refunds.ts',
    line: 6,
    code: `export function postRefund(order: Order, now = Date.now()) {
  const block = refundBlock(order, now)
  if (block) return { status: 409, reason: block }
  const request = saveRequest({ id: \`r-\${order.id}\`, … })
  enqueueRefundEvent(request.orderId)
  return { status: 202 }
}`
  },
  store: {
    label: 'store/refunds.ts:8',
    where: 'store/refunds.ts',
    line: 8,
    code: `/** One request per order: a second request for the same order returns the first. */
export function saveRequest(request: RefundRequest): RefundRequest {
  const existing = [...requests.values()].find(r => r.orderId === request.orderId)
  if (existing) return existing
  requests.set(request.id, request)
  return request
}`
  },
  worker: {
    label: 'worker/notify.ts:9',
    where: 'worker/notify.ts',
    line: 9,
    code: `/** Sends queued events to the customer, oldest first. */
export function drain(send: (event: Event) => void): number {
  let sent = 0
  while (queue.length) { send(queue.shift()!); sent++ }
  return sent
}`
  }
}

/** `**words**` in the content become highlighted words. */
export const marked = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<mark class="hl">$1</mark>')

const cite = (key: string) => `<button class="lb-cite" type="button" data-source="${key}">${esc(SOURCES[key].label)}</button>`

/** The live board: cards, the arrows between them, a test you can take. */
function liveBoard() {
  const cards = [
    {
      id: 'short', x: 3, y: 8, w: 30, kind: 'Summary', title: 'In short',
      body: 'Refunds now say <em>why</em> they are refused: not paid, already refunded, or past the 30-day window. Each order keeps at most one request.',
      cites: ['pr', 'core']
    },
    {
      id: 'how', x: 36, y: 5, w: 35, kind: 'How it works', title: 'A customer asks for a refund',
      body: `<svg class="lb-flow" viewBox="0 0 260 92" aria-label="Refund API asks Refund rules, saves to Request store, queues for Notify worker">
  <g class="lb-node"><rect x="2" y="34" width="70" height="26" rx="6"/><text x="37" y="51">Refund API</text></g>
  <g class="lb-node"><rect x="104" y="4" width="76" height="24" rx="6"/><text x="142" y="20">Refund rules</text></g>
  <g class="lb-node"><rect x="104" y="36" width="76" height="24" rx="6"/><text x="142" y="52">Request store</text></g>
  <g class="lb-node"><rect x="104" y="68" width="76" height="22" rx="6"/><text x="142" y="83">Notify worker</text></g>
  <path d="M72 44 C88 44 90 16 104 16M72 47 H104M72 50 C88 50 90 79 104 79"/>
  <g class="lb-step"><circle cx="196" cy="16" r="7"/><text x="196" y="19.5">1</text></g>
  <g class="lb-step"><circle cx="196" cy="48" r="7"/><text x="196" y="51.5">2</text></g>
  <g class="lb-step"><circle cx="196" cy="79" r="7"/><text x="196" y="82.5">3</text></g>
</svg>`,
      cites: ['api', 'worker']
    },
    {
      id: 'decision', x: 75, y: 12, w: 23, kind: 'Decision', title: '409, not 422',
      body: 'A refusal conflicts with the <em>order’s state</em>; the request itself is well formed. The reason travels in the body.',
      cites: ['api']
    },
    {
      id: 'risk', x: 44, y: 58, w: 28, kind: 'Risk', title: 'Two requests at once',
      body: 'Both could pass the check before either is saved. <code>saveRequest</code> returns the first, so it stays one per order.',
      cites: ['store']
    },
    {
      id: 'glossary', x: 6, y: 53, w: 27, kind: 'Glossary', title: 'Words on this board',
      body: '<dl><dt>RefundBlock</dt><dd>Why a refund is refused.</dd><dt>window</dt><dd>30 days after payment.</dd><dt>drain</dt><dd>Send queued events, oldest first.</dd></dl>',
      cites: ['core']
    }
  ]
  const card = (c: (typeof cards)[number]) => `<article class="lb-card" data-card="${c.id}" style="--x:${c.x}%;--y:${c.y}%;--w:${c.w}%">
    <header class="lb-card-head"><span class="lb-kind">${c.kind}</span><span class="lb-grip" aria-hidden="true">⋮⋮</span></header>
    <h4>${c.title}</h4>
    <div class="lb-body">${c.body}</div>
    <div class="lb-hidden" aria-hidden="true">Answer hidden while you test</div>
    <footer class="lb-cites">${c.cites.map(cite).join('')}</footer>
  </article>`
  return `<div class="live-board" data-live-board>
  <div class="lb-chrome">
    <span class="lb-dots"><i></i><i></i><i></i></span>
    <span class="lb-name">What happened: refunds that say why</span>
    <span class="lb-actions">
      <button class="lb-btn" type="button" data-action="tidy">Tidy</button>
      <button class="lb-btn lb-btn-primary" type="button" data-action="test" aria-pressed="false">Test yourself</button>
    </span>
  </div>
  <div class="lb-canvas">
    <svg class="lb-edges" aria-hidden="true"><defs><marker id="lb-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z"/></marker></defs></svg>
    ${cards.map(card).join('\n    ')}
    <div class="lb-popover" role="tooltip" hidden><div class="lb-pop-where"></div><pre></pre></div>
    <form class="lb-quiz" hidden>
      <span class="lb-kind">Question 1 of 1 · the board is closed</span>
      <label for="lb-answer">Why does a refused refund answer <strong>409</strong> and not 422?</label>
      <textarea id="lb-answer" rows="3" placeholder="Answer as you would at a whiteboard…"></textarea>
      <div class="lb-quiz-actions"><button class="lb-btn lb-btn-primary" type="submit">Answer</button><button class="lb-btn" type="button" data-action="giveup">I don’t know</button></div>
      <div class="lb-grade" aria-live="polite"></div>
      <p class="lb-fine">On this page a keyword check grades you. The app asks Claude, and grades reasons, not words.</p>
    </form>
  </div>
  <p class="lb-hint"><span>Drag the cards</span><span>Hover a source</span><span>Press Test yourself</span></p>
</div>`
}

export function home(opts: {
  tagline: string
  intro: string
  tour: { src: string; image: string | null }
  story: StoryChapter[]
  clips: Clip[]
  commands: string[]
  arrow: string
  play: string
}) {
  const { story, clips } = opts
  return `<main class="home">
  <section class="hero2">
    <div class="hero2-copy" data-reveal>
      <p class="hero2-kicker"><span class="dot-live"></span> Local-first · Claude-powered</p>
      <h1 class="hero2-title">Explain it.<br>Defend it.<br><span class="serif">With the code closed.</span></h1>
      <p class="hero2-intro">${marked(opts.intro)}</p>
      <div class="hero2-actions">
        <a class="button button-primary" href="#story">${opts.play} Watch it work</a>
        <a class="button button-ghost" href="/docs/getting-started.html">Get started ${opts.arrow}</a>
      </div>
    </div>
    <div class="hero2-board">${liveBoard()}</div>
  </section>

  <section class="story" id="story">
    <div class="story-steps">
      <p class="story-label">The tour, as you scroll</p>
      ${story.map((c, i) => `<article class="story-step" data-step="${i}" data-at="${c.at}" data-until="${story[i + 1]?.at ?? c.until ?? ''}">
        <span class="story-kicker"><b>${String(i + 1).padStart(2, '0')}</b> ${esc(c.kicker)}</span>
        <h2>${esc(c.title)}</h2>
        <p>${esc(c.body)}</p>
        ${c.clip ? `<a class="story-clip" href="/videos/${c.clip}.html">Watch the clip ${opts.arrow}</a>` : ''}
      </article>`).join('\n      ')}
    </div>
    <div class="story-stage">
      <div class="story-frame">
        <video class="story-video" muted playsinline preload="metadata"${opts.tour.image ? ` poster="${opts.tour.image}"` : ''} src="${esc(opts.tour.src)}"></video>
        <div class="story-bar">
          <div class="story-rail">${story.map((c, i) => `<button type="button" class="story-seg" data-seg="${i}" aria-label="${esc(c.kicker)}"><i></i></button>`).join('')}</div>
          <button type="button" class="story-sound" aria-pressed="false">Sound off</button>
        </div>
      </div>
    </div>
  </section>

  <section class="reel-section">
    <div class="reel-head" data-reveal>
      <h2>Each part, <span class="serif">in under a minute.</span></h2>
      <p>Short clips for whoever asks what this does.</p>
    </div>
    <div class="reel" tabindex="0" aria-label="Feature clips">
      ${clips.map((v, i) => `<a class="clip-card" href="/videos/${v.id}.html" data-reveal style="--i:${i}">
        <div class="thumb" data-preview="${esc(v.src)}">${v.image ? `<img src="${v.image}" alt="" loading="lazy">` : '<div class="thumb-blank"></div>'}${v.length ? `<span class="thumb-length">${v.length}</span>` : ''}</div>
        <span class="reel-n">0${i + 1}</span>
        <h3>${esc(v.title)}</h3>
        <p>${esc(v.summary)}</p>
      </a>`).join('\n      ')}
    </div>
  </section>

  <section class="vows">
    <h2 class="vows-title" data-reveal>Three promises</h2>
    <ol class="vows-list">
      <li data-reveal><span>Nothing calls the model</span> <em class="serif">until you click or ask.</em></li>
      <li data-reveal><span>Secrets and tokens are stripped</span> <em class="serif">before anything is stored.</em></li>
      <li data-reveal><span>Every card cites</span> <em class="serif">a commit, a line, a comment.</em></li>
    </ol>
  </section>

  <section class="try" data-reveal>
    <div>
      <h2>Your own change, <span class="serif">in two minutes.</span></h2>
      <p>Node 23.6+ and git. The demo board comes from a made-up repository, so you can try everything before pointing it at your own work.</p>
      <a class="button" href="/docs/getting-started.html">Read the setup ${opts.arrow}</a>
    </div>
    <div class="terminal">
      <div class="terminal-bar"><span></span><span></span><span></span><button class="code-copy" type="button" data-copy="${esc(opts.commands.join('\n'))}">Copy</button></div>
      <pre>${opts.commands.map(c => `<span class="prompt">$</span> ${esc(c)}`).join('\n')}</pre>
    </div>
  </section>
</main>
<script type="application/json" id="lb-sources">${JSON.stringify(SOURCES).replace(/</g, '\\u003c')}</script>
<script src="/home.js"></script>`
}
