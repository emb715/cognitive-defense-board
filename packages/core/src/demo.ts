import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CommentStore } from './comments.ts'
import { dataHome } from './db.ts'
import { defaultAdapters } from './evidence/adapters.ts'
import { collectChange } from './evidence/collect.ts'
import { EvidenceStore } from './evidence/store.ts'
import type { EvidenceRecord } from './evidence/types.ts'
import type { BoardStore } from './store.ts'
import type { Board, ItemData } from './types.ts'
import { buildWhatHappened } from './whathappened/build.ts'

/**
 * The kitchen sink: a board that shows every component with sample data, made without a model
 * call. A small demo repository (a refunds feature) is written and committed for real, so the
 * code anchors, diffs, dependency scan and timeline come from real git history; the findings are
 * written by hand and cite those records; then the whiteboard basics, a comment thread and a
 * suggestion are added. Running it again replaces the previous kitchen sink.
 */
export const KITCHEN_SINK = 'Kitchen sink: refunds that say why'

type File = { path: string; text: string }
type Commit = { message: string; at: string; files: File[] }

const BEFORE: Commit = {
  message: 'feat: refunds for paid orders',
  at: '2026-11-24T10:00:00Z',
  files: [
    {
      path: 'core/refunds.ts',
      text: `export type Order = { id: string; paid: boolean; refunded: boolean; paidAt: number; total: number }

/** A paid order that was not refunded yet can be refunded. */
export function canRefund(order: Order): boolean {
  return order.paid && !order.refunded
}
`
    },
    {
      path: 'api/routes/refunds.ts',
      text: `import { canRefund, type Order } from '../../core/refunds'

export function postRefund(order: Order): { status: number } {
  if (!canRefund(order)) return { status: 403 }
  return { status: 202 }
}
`
    },
    {
      path: 'billing/invoice.ts',
      text: `import { canRefund, type Order } from '../core/refunds'

/** Invoices show a refund link only when a refund is possible. */
export function refundLink(order: Order): string | null {
  return canRefund(order) ? \`/orders/\${order.id}/refund\` : null
}
`
    },
    {
      path: 'worker/notify.ts',
      text: `export type Event = { kind: string; orderId: string }
const queue: Event[] = []

export function enqueue(event: Event): void {
  queue.push(event)
}
`
    }
  ]
}

const CHANGE: Commit[] = [
  {
    message: 'feat(core): refusals say why',
    at: '2026-11-25T09:30:00Z',
    files: [
      {
        path: 'core/refunds.ts',
        text: `export type Order = { id: string; paid: boolean; refunded: boolean; paidAt: number; total: number }

/** Why a refund is refused, so the customer is told instead of seeing a bare 403. */
export type RefundBlock = 'NotPaid' | 'AlreadyRefunded' | 'WindowClosed'

/** Refunds are open for 30 days after payment. */
export const WINDOW_DAYS = 30

export function refundBlock(order: Order, now: number): RefundBlock | null {
  if (!order.paid) return 'NotPaid'
  if (order.refunded) return 'AlreadyRefunded'
  if (now - order.paidAt > WINDOW_DAYS * 86_400_000) return 'WindowClosed'
  return null
}

/** Kept for callers that only need yes or no. */
export function canRefund(order: Order, now = Date.now()): boolean {
  return refundBlock(order, now) === null
}
`
      }
    ]
  },
  {
    message: 'feat(store): keep refund requests',
    at: '2026-11-25T15:10:00Z',
    files: [
      {
        path: 'store/refunds.ts',
        text: `import type { RefundBlock } from '../core/refunds'

export type RefundRequest = { id: string; orderId: string; amount: number; state: 'requested' | 'approved' | 'rejected' | 'paid'; reason: RefundBlock | null; at: number }

const requests = new Map<string, RefundRequest>()

/** One request per order: a second request for the same order returns the first. */
export function saveRequest(request: RefundRequest): RefundRequest {
  const existing = [...requests.values()].find(r => r.orderId === request.orderId)
  if (existing) return existing
  requests.set(request.id, request)
  return request
}

export function approve(id: string): RefundRequest | undefined {
  const r = requests.get(id)
  if (r && r.state === 'requested') r.state = 'approved'
  return r
}
`
      }
    ]
  },
  {
    message: 'feat(api): refund endpoint with reasons',
    at: '2026-11-26T11:45:00Z',
    files: [
      {
        path: 'api/routes/refunds.ts',
        text: `import { refundBlock, type Order } from '../../core/refunds'
import { saveRequest } from '../../store/refunds'
import { enqueue } from '../../worker/notify'

/** The customer asks for a refund: refused with a reason, or recorded and announced. */
export function postRefund(order: Order, now = Date.now()): { status: number; reason?: string } {
  const block = refundBlock(order, now)
  if (block) return { status: 409, reason: block }
  const request = saveRequest({ id: \`r-\${order.id}\`, orderId: order.id, amount: order.total, state: 'requested', reason: null, at: now })
  enqueueRefundEvent(request.orderId)
  return { status: 202 }
}

function enqueueRefundEvent(orderId: string): void {
  enqueue({ kind: 'refund.requested', orderId })
}
`
      },
      {
        path: 'worker/notify.ts',
        text: `export type Event = { kind: 'refund.requested' | 'refund.approved' | string; orderId: string }
const queue: Event[] = []

export function enqueue(event: Event): void {
  queue.push(event)
}

/** Sends queued events to the customer, oldest first. */
export function drain(send: (event: Event) => void): number {
  let sent = 0
  while (queue.length) {
    send(queue.shift()!)
    sent++
  }
  return sent
}
`
      },
      {
        path: 'tests/refunds.test.ts',
        text: `import { refundBlock } from '../core/refunds'
const day = 86_400_000
console.assert(refundBlock({ id: 'a', paid: true, refunded: false, paidAt: 0, total: 10 }, 31 * day) === 'WindowClosed')
`
      }
    ]
  }
]

/** Write the demo repository from scratch and commit its history; returns its path and the range. */
function writeRepo(dir: string): { repo: string; range: string } {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const git = (args: string[], at?: string) =>
    execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}) }
    })
      .toString()
      .trim()
  git(['init', '-q', '-b', 'main'])
  const commit = (c: Commit) => {
    for (const f of c.files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true })
      writeFileSync(join(dir, f.path), f.text)
    }
    git(['add', '.'])
    git(['commit', '-q', '-m', c.message], c.at)
    return git(['rev-parse', 'HEAD'])
  }
  const base = commit(BEFORE)
  let head = base
  for (const c of CHANGE) head = commit(c)
  return { repo: dir, range: `${base}..${head}` }
}

/** Records a real change would collect from GitHub and a Claude Code session, made up for the demo. */
function sampleRecords(repoName: string): EvidenceRecord[] {
  const gh = (n: number, path = '') => ({ kind: 'github' as const, url: `https://github.com/demo/${repoName}/pull/${n}${path}`, repo: `demo/${repoName}`, number: n })
  const session = (at: string) => ({ kind: 'session' as const, source: 'claude-code' as const, sessionId: 'demo-session-1', at })
  const t = (iso: string) => Date.parse(iso)
  return [
    { id: 'demo:pr:12', source: 'github', kind: 'pr', at: t('2026-11-26T12:00:00Z'), ref: gh(12), title: '#12 Refunds that say why', text: 'Customers get a reason when a refund is refused (not paid, already refunded, window closed) instead of a bare 403. Requests are kept, one per order, and the worker tells the customer.', meta: { number: 12, state: 'MERGED', mergedAt: '2026-11-26T16:00:00Z', head: 'refund-reasons', base: 'main' } },
    { id: 'demo:review:12', source: 'github', kind: 'review', at: t('2026-11-26T14:00:00Z'), ref: gh(12, '#review-1'), title: 'Review on #12', text: 'Why 409 and not 422? Also: what stops a customer from requesting the same refund twice?', meta: { state: 'COMMENTED', author: 'reviewer' } },
    { id: 'demo:check:12', source: 'github', kind: 'check', at: t('2026-11-26T12:20:00Z'), ref: gh(12, '/checks'), title: 'lint failed', text: '', meta: { name: 'lint', conclusion: 'failure' } },
    { id: 'demo:msg:1', source: 'claude-code', kind: 'session_message', at: t('2026-11-25T09:00:00Z'), ref: session('2026-11-25T09:00:00Z'), title: 'Refunds should tell the customer why', text: 'Refunds should tell the customer why they were refused. Keep canRefund working for billing, and only one request per order.', meta: { role: 'user' } },
    { id: 'demo:msg:2', source: 'claude-code', kind: 'session_message', at: t('2026-11-25T09:05:00Z'), ref: session('2026-11-25T09:05:00Z'), title: 'A reason type instead of a boolean', text: 'I will return a RefundBlock reason instead of a boolean, because the API needs to tell the customer which rule refused them; canRefund stays as a wrapper so billing keeps working.', meta: { role: 'assistant' } },
    { id: 'demo:msg:3', source: 'claude-code', kind: 'session_message', at: t('2026-11-25T15:00:00Z'), ref: session('2026-11-25T15:00:00Z'), title: 'Keep requests in memory for now', text: 'Keep requests in a map for now; the database table can come in the next PR. A second request for the same order returns the first one.', meta: { role: 'user' } }
  ]
}

/** Hand-written findings that exercise every component, citing the records collected above. */
function findings(records: EvidenceRecord[]) {
  const commit = (subject: string) => records.find(r => r.kind === 'commit' && r.title.startsWith(subject))?.id
  const file = (path: string) => records.filter(r => r.kind === 'file_change' && r.meta.path === path).map(r => r.id)
  const ids = (...xs: Array<string | string[] | undefined>) => xs.flat().filter((x): x is string => Boolean(x))
  const core = commit('feat(core)')
  const store = commit('feat(store)')
  const api = commit('feat(api)')
  return {
    summary: 'Refunds now say why they are refused (not paid, already refunded, or past the 30-day window) instead of a bare 403. Each order keeps at most one refund request, and the worker tells the customer when one is recorded. Billing keeps working through the old yes/no check.',
    summary_evidence: ids('demo:pr:12', core, api),
    overview: {
      summary: 'The API asks the refund rules whether an order can be refunded. A refusal goes back to the customer with its reason. Otherwise the request is stored once per order and an event is queued for the worker, which tells the customer.',
      parts: [
        { name: 'Refund API', does: 'Takes a customer\'s refund request and answers with a reason or 202.', area: 'api/routes', evidence: file('api/routes/refunds.ts') },
        { name: 'Refund rules', does: 'Decides why a refund is refused, if it is.', area: 'core', evidence: file('core/refunds.ts') },
        { name: 'Request store', does: 'Keeps one refund request per order.', area: 'store', evidence: file('store/refunds.ts') },
        { name: 'Notify worker', does: 'Sends queued refund events to the customer.', area: 'worker', evidence: file('worker/notify.ts') },
        { name: 'Billing', does: 'Shows a refund link on invoices.', area: 'billing', evidence: ids('demo:msg:1') }
      ],
      flows: [
        { from: 'Refund API', to: 'Refund rules', carries: 'the order and the time', evidence: ids(api) },
        { from: 'Refund API', to: 'Request store', carries: 'a new refund request', evidence: ids(api) },
        { from: 'Refund API', to: 'Notify worker', carries: 'refund.requested event', evidence: ids(api) },
        { from: 'Billing', to: 'Refund rules', carries: 'canRefund yes/no', evidence: ids('demo:msg:2') }
      ],
      evidence: ids(api, core)
    },
    sequences: [
      {
        title: 'A customer asks for a refund',
        trigger: 'the customer presses Refund on a paid order',
        steps: [
          { from: 'Customer', to: 'Refund API', label: 'POST refund for the order', style: 'call', path: 'api/routes/refunds.ts', symbol: 'postRefund', evidence: ids(api) },
          { from: 'Refund API', to: 'Refund rules', label: 'refundBlock(order, now)', style: 'call', path: 'core/refunds.ts', symbol: 'refundBlock', evidence: ids(core) },
          { from: 'Refund rules', to: 'Refund API', label: 'null, or NotPaid / AlreadyRefunded / WindowClosed', style: 'return', path: 'core/refunds.ts', symbol: 'RefundBlock', evidence: ids(core) },
          { from: 'Refund API', to: 'Customer', label: '409 with the reason, when refused', style: 'return', path: 'api/routes/refunds.ts', symbol: '409', evidence: ids(api) },
          { from: 'Refund API', to: 'Request store', label: 'saveRequest(request)', style: 'call', path: 'store/refunds.ts', symbol: 'saveRequest', evidence: ids(store) },
          { from: 'Refund API', to: 'Notify worker', label: 'enqueue refund.requested', style: 'async', path: 'api/routes/refunds.ts', symbol: 'enqueueRefundEvent', evidence: ids(api) },
          { from: 'Notify worker', to: 'Customer', label: 'drain: send the event', style: 'async', path: 'worker/notify.ts', symbol: 'drain', evidence: ids(api) }
        ],
        evidence: ids(api)
      }
    ],
    states: [
      {
        name: 'A refund request',
        states: ['requested', 'approved', 'paid', 'rejected'],
        initial: 'requested',
        final: ['paid', 'rejected'],
        transitions: [
          { from: 'requested', to: 'approved', trigger: 'approve(id)', guard: 'state is requested', path: 'store/refunds.ts', symbol: 'approve', evidence: ids(store) },
          { from: 'requested', to: 'rejected', trigger: 'refused by a rule', guard: 'refundBlock is not null', path: 'core/refunds.ts', symbol: 'refundBlock', evidence: ids(core) },
          { from: 'approved', to: 'paid', trigger: 'payment provider confirms', guard: '', evidence: ids('demo:pr:12') }
        ],
        area: 'store',
        evidence: ids(store)
      }
    ],
    requirements: [
      { id: 'R1', text: 'Refunds should tell the customer why they were refused.', by: 'person', evidence: ids('demo:msg:1') },
      { id: 'R2', text: 'Keep canRefund working for billing.', by: 'person', evidence: ids('demo:msg:1') },
      { id: 'R3', text: 'Only one request per order.', by: 'person', evidence: ids('demo:msg:1') },
      { id: 'R4', text: 'Say what stops a customer from requesting the same refund twice.', by: 'reviewer', evidence: ids('demo:review:12') }
    ],
    impact: [{ area: 'billing', how: 'Invoices still call canRefund, which now also closes after 30 days, so the refund link disappears for old orders.', evidence: ids(core) }],
    areas: [
      { name: 'core', what_changed: 'canRefund became refundBlock, which returns why.', before: 'A yes/no check.', after: 'A reason, with a 30-day window.', evidence: file('core/refunds.ts') },
      { name: 'api/routes', what_changed: 'The endpoint answers 409 with a reason, stores the request and queues an event.', before: '403 with no reason.', after: '409 with the reason, or 202.', evidence: file('api/routes/refunds.ts') },
      { name: 'store', what_changed: 'New request store, one per order.', evidence: file('store/refunds.ts') },
      { name: 'worker', what_changed: 'The worker can now drain its queue.', evidence: file('worker/notify.ts') }
    ],
    decisions: [
      {
        title: 'Return a reason, not a boolean',
        decided: 'refundBlock returns NotPaid, AlreadyRefunded or WindowClosed',
        alternatives: ['Keep canRefund and log the reason', 'Throw an error per rule'],
        why: 'the API has to tell the customer which rule refused them',
        tradeoffs: ['callers that only want yes/no use the wrapper'],
        owner: 'person',
        serves: ['R1', 'R2'],
        area: 'core',
        criteria: ['tells the customer', 'billing keeps working', 'simplicity'],
        options: [
          { name: 'Reason type', chosen: true, ratings: [{ criterion: 'tells the customer', rating: 'good', note: 'one value per rule' }, { criterion: 'billing keeps working', rating: 'good', note: 'canRefund wraps it' }, { criterion: 'simplicity', rating: 'ok', note: 'a new type' }], evidence: ids('demo:msg:2') },
          { name: 'Log the reason', chosen: false, ratings: [{ criterion: 'tells the customer', rating: 'poor', note: 'only the logs know' }, { criterion: 'billing keeps working', rating: 'good', note: 'nothing changes' }, { criterion: 'simplicity', rating: 'good', note: 'one log line' }], evidence: ids('demo:msg:2') },
          { name: 'Throw per rule', chosen: false, ratings: [{ criterion: 'tells the customer', rating: 'ok', note: 'needs a catch' }, { criterion: 'billing keeps working', rating: 'poor', note: 'billing must catch' }], evidence: ids('demo:msg:2') }
        ],
        evidence: ids('demo:msg:2', core)
      },
      {
        title: '409 for a refused refund',
        decided: 'answer 409 Conflict with the reason',
        alternatives: ['422 Unprocessable', '403 as before'],
        why: 'not recorded',
        tradeoffs: [],
        owner: 'agent',
        serves: ['R1'],
        area: 'api/routes',
        criteria: ['matches HTTP meaning', 'clients already handle it'],
        options: [
          { name: '409', chosen: true, ratings: [{ criterion: 'matches HTTP meaning', rating: 'ok', note: 'the order state conflicts' }], evidence: ids(api) },
          { name: '422', chosen: false, ratings: [{ criterion: 'matches HTTP meaning', rating: 'ok', note: 'the request is valid' }], evidence: ids('demo:review:12') }
        ],
        evidence: ids(api, 'demo:review:12')
      },
      {
        title: 'Requests in memory for now',
        decided: 'keep requests in a map until the next PR adds a table',
        alternatives: ['add the database table now'],
        why: 'ship the reasons first, persistence next',
        tradeoffs: ['requests are lost on restart'],
        owner: 'person',
        serves: [],
        area: 'store',
        evidence: ids('demo:msg:3', store)
      }
    ],
    data_structures: [
      {
        name: 'RefundRequest',
        shape: 'a record per request, kept in a map by id',
        read_write: 'written once by the API, state changed by approve',
        cost: 'grows with requests; lost on restart',
        why: 'enough until the table lands',
        area: 'store',
        fields: [
          { name: 'id', type: 'string', note: 'key' },
          { name: 'orderId', type: 'string', note: 'unique' },
          { name: 'amount', type: 'number', note: '' },
          { name: 'state', type: 'requested|approved|rejected|paid', note: '' },
          { name: 'reason', type: 'RefundBlock', note: 'nullable' }
        ],
        relations: [{ to: 'Order', cardinality: 'n–1', label: 'refunds', evidence: ids(store) }],
        evidence: ids(store)
      },
      {
        name: 'Order',
        shape: 'a record from the orders service',
        read_write: 'read by the rules; never written here',
        cost: 'none added',
        why: 'owned elsewhere',
        area: 'core',
        fields: [
          { name: 'id', type: 'string', note: 'key' },
          { name: 'paid', type: 'boolean', note: '' },
          { name: 'refunded', type: 'boolean', note: '' },
          { name: 'paidAt', type: 'epoch ms', note: '' }
        ],
        relations: [],
        evidence: ids(core)
      }
    ],
    context: {
      system: 'Shop',
      does: 'sells and refunds orders',
      summary: 'The change lives in the refunds path of the shop backend.',
      actors: [{ name: 'Customer', does: 'asks for refunds', to: 'API', evidence: ids('demo:msg:1') }],
      neighbours: [{ name: 'Payment provider', does: 'pays approved refunds', to: 'Worker', evidence: ids('demo:pr:12') }],
      containers: [
        { name: 'API', does: 'answers customers', changed: true, area: 'api/routes', evidence: ids(api) },
        { name: 'Worker', does: 'sends events', changed: true, area: 'worker', evidence: ids(api) },
        { name: 'Billing', does: 'makes invoices', changed: false, area: 'billing', evidence: ids(core) }
      ],
      evidence: ids('demo:pr:12')
    },
    boundaries: [
      { actor: 'A customer', can_reach: 'the refund endpoint', crosses: 'a refund request', zone: 'API', check: 'refundBlock checks paid, refunded and the window', gap: '', area: 'api/routes', evidence: ids(api, core) },
      { actor: 'A customer', can_reach: 'repeat requests', crosses: 'a duplicate request', zone: 'API', check: 'saveRequest returns the first request for an order', gap: 'nothing limits how often the endpoint is called', area: 'store', evidence: ids(store, 'demo:review:12') }
    ],
    failures: [
      { mode: 'The server restarts and the requests are gone', user_sees: 'a refund they asked for never arrives', signal: 'requests count drops to zero after a deploy', area: 'store', evidence: ids('demo:msg:3') },
      { mode: 'The worker stops draining', user_sees: 'no message after asking', signal: 'queue length keeps growing', area: 'worker', evidence: ids(api) }
    ],
    invariants: [{ title: 'One request per order', relies_on: 'saveRequest finds an existing request by orderId', breaks_if: 'two requests race in, since the check and the insert are separate', area: 'store', evidence: ids(store) }],
    risks: [
      { title: 'Requests lost on restart', kind: 'risk', detail: 'In-memory store until the table lands.', likelihood: 'high', impact: 'medium', area: 'store', evidence: ids('demo:msg:3') },
      { title: 'Lint failed on the PR', kind: 'loose_end', detail: 'The lint check failed and was not re-run.', likelihood: 'medium', impact: 'low', evidence: ids('demo:check:12') },
      { title: 'Add the refund_requests table', kind: 'follow_up', detail: 'Promised for the next PR.', likelihood: 'low', impact: 'medium', area: 'store', evidence: ids('demo:msg:3') }
    ],
    plan_vs_actual: [
      { planned: 'Tell customers why a refund was refused', actual: 'Done: 409 with the reason', status: 'done', why: '', evidence: ids('demo:msg:1', api) },
      { planned: 'Store requests in the database', actual: 'Kept in memory for now', status: 'changed', why: 'ship the reasons first', evidence: ids('demo:msg:3') }
    ],
    glossary: [
      { term: 'RefundBlock', meaning: 'The reason a refund is refused: NotPaid, AlreadyRefunded or WindowClosed.', evidence: ids(core) },
      { term: 'window', meaning: 'The 30 days after payment during which a refund can be asked for.', evidence: ids(core) },
      { term: 'drain', meaning: 'The worker sending every queued event, oldest first.', evidence: ids(api) }
    ]
  }
}

/** Notes, an action item, text, an arrow and a pen stroke, in their own section under the board. */
function basics(board: Board): Array<ItemData & { id: string }> {
  const bottom = Math.max(0, ...board.items.map(i => ('y' in i && 'h' in i ? i.y + i.h : 'y' in i ? i.y : 0)))
  const y = bottom + 160
  const id = (s: string) => `ks-${s}`
  return [
    { id: id('group'), kind: 'group', title: 'Whiteboard basics', color: 'yellow', x: 0, y, w: 1160, h: 420 },
    { id: id('title'), kind: 'text', text: 'Anything you add yourself', size: 'large', x: 24, y: y + 70, group: id('group') },
    { id: id('note1'), kind: 'note', text: 'A note: double-click to edit, drag to move.', color: 'yellow', x: 24, y: y + 130, w: 220, h: 130, group: id('group') },
    { id: id('note2'), kind: 'note', text: 'Ask the reviewer about 409 vs 422.', color: 'blue', x: 300, y: y + 130, w: 220, h: 130, group: id('group') },
    { id: id('action'), kind: 'action', text: 'Add the refund_requests table', owner: 'you', due: '2026-12-15', done: false, x: 580, y: y + 130, w: 240, h: 130, group: id('group') },
    { id: id('arrow'), kind: 'arrow', from: id('note1'), to: id('note2'), label: 'then' },
    { id: id('pen'), kind: 'stroke', x: 880, y: y + 140, points: [0, 60, 30, 20, 60, 70, 90, 10, 120, 60, 150, 30, 180, 80, 210, 40], color: 'ink', width: 3, group: id('group') }
  ] as Array<ItemData & { id: string }>
}

export async function kitchenSink(boards: BoardStore, options: { home?: string } = {}): Promise<{ change: string; board: string }> {
  const home = options.home ?? dataHome()
  const evidence = new EvidenceStore(boards.db)
  for (const old of evidence.listChanges().filter(c => c.name === KITCHEN_SINK)) {
    const board = evidence.change(old.id).board
    evidence.deleteChange(old.id)
    if (board && boards.findBoard(board)) boards.deleteBoard(board)
  }
  const { repo, range } = writeRepo(join(home, 'demo', 'refunds'))
  const change = evidence.createChange(KITCHEN_SINK, { repo, commits: { range } })
  await collectChange(boards, evidence, change.id, defaultAdapters, { github: false })
  evidence.addRecords(change.id, sampleRecords('refunds'))
  const records = evidence.timeline(change.id, { limit: 2000 }).records
  const built = await buildWhatHappened({ boards, evidence, home }, change.id, { findings: findings(records) })
  boards.apply(built.board.id, basics(built.board).map(item => ({ op: 'put' as const, item })), { actor: 'you', label: 'Kitchen sink basics', undoable: false })

  // A comment thread on the first decision, with a reply, and a suggestion waiting for review.
  const board = boards.getBoard(built.board.id)
  const decision = board.items.find(i => i.kind === 'card' && i.role === 'decision' && i.title === '409 for a refused refund')
  const comments = new CommentStore(boards.db)
  const thread = comments.create(board.id, { item: decision?.id ?? null, author: 'you', text: 'Why 409 and not 422 here? The reviewer asked too.' })
  comments.reply(thread.id, { author: 'claude', text: 'The PR does not say. 409 fits "the order\'s state conflicts with a refund"; 422 fits "the request itself is malformed". Worth writing the reason down.' })
  boards.propose(board.id, {
    from: 'claude',
    summary: 'Write down why 409',
    items: [{ kind: 'action', text: 'Note in the PR why 409 and not 422', owner: 'you', reason: 'The decision card says the reason is not recorded.' }]
  })
  return { change: change.id, board: board.id }
}
