import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { ModelError, type ModelRunner } from './model-io.ts'
import { boardFromPlan, planFromText } from './plan.ts'
import { InvalidChange } from './sanitize.ts'
import { moreRoutes, type FileReply } from './routes.ts'
import { createServices, type Services } from './services.ts'
import { BoardStore, NotFound } from './store.ts'
import { LAYOUTS, type Change, type Layout } from './types.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2'
}
const MAX_BODY = 2 * 1024 * 1024

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type HttpOptions = { port: number; webDir?: string; token?: string; services?: Services; store?: BoardStore; runner?: ModelRunner }

/**
 * The canvas's backend. Local only: bound to 127.0.0.1, Host header checked (no DNS rebinding),
 * and every API call carries a token the server makes at launch and writes into the page.
 */
export function createHttpServer(options: HttpOptions): { server: Server; token: string } {
  const { port } = options
  const services = options.services ?? createServices({ boards: options.store, model: options.runner })
  const store = services.boards
  const runner = services.model
  const token = options.token ?? randomBytes(24).toString('hex')
  const webDir = options.webDir && existsSync(options.webDir) ? resolve(options.webDir) : null
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const planRuns = new Set<AbortController>()

  // Open comment threads ride along with the board, so badges and the Comments tab follow every refresh.
  const view = (id: string) => ({ board: store.getBoard(id), history: store.history(id), proposals: store.proposals(id), comments: services.comments.threads({ board: id, resolved: false }) })

  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > MAX_BODY) throw new HttpError(413, 'request too large')
      chunks.push(chunk as Buffer)
    }
    if (size === 0) return {}
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
      return value
    } catch {
      throw new HttpError(400, 'body must be a JSON object')
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const path = url.pathname.replace(/^\/api/, '')
    const method = req.method ?? 'GET'
    const parts = path.split('/').filter(Boolean)

    if (path === '/boards' && method === 'GET') return { boards: store.listBoards() }
    if (path === '/boards' && method === 'POST') {
      const input = await body(req)
      const layout = LAYOUTS.includes(input.layout as Layout) ? (input.layout as Layout) : 'free'
      return view(store.createBoard({ name: String(input.name ?? ''), layout }).id)
    }
    if (path === '/boards/from-plan' && method === 'POST') {
      const input = await body(req)
      const description = String(input.description ?? '').trim()
      if (!description) throw new HttpError(400, 'describe the plan first')
      const layout = LAYOUTS.includes(input.layout as Layout) ? (input.layout as Layout) : undefined
      const abort = new AbortController()
      planRuns.add(abort)
      req.on('close', () => !res.writableEnded && abort.abort())
      try {
        const plan = await planFromText(runner, description, layout, abort.signal)
        return view(boardFromPlan(store, plan, 'you').id)
      } finally {
        planRuns.delete(abort)
      }
    }
    if (parts[0] === 'boards' && parts[1]) {
      const id = parts[1]
      if (parts.length === 2 && method === 'GET') return view(id)
      if (parts.length === 2 && method === 'PATCH') {
        store.renameBoard(id, String((await body(req)).name ?? ''))
        return view(id)
      }
      if (parts.length === 2 && method === 'DELETE') {
        store.deleteBoard(id)
        return { ok: true }
      }
      if (parts[2] === 'changes' && method === 'POST') {
        const input = await body(req)
        if (!Array.isArray(input.changes)) throw new HttpError(400, 'changes must be a list')
        const result = store.apply(id, input.changes as Change[], { actor: 'you', undoable: input.undoable !== false, label: typeof input.label === 'string' ? input.label.slice(0, 120) : undefined })
        return { ...view(id), ids: result.ids }
      }
      if ((parts[2] === 'undo' || parts[2] === 'redo') && method === 'POST') {
        // Run it first: the view must show the board after the step.
        const result = parts[2] === 'undo' ? store.undo(id) : store.redo(id)
        return { ...view(id), ...pick(result) }
      }
    }
    if (parts[0] === 'proposal-items' && parts[1] && method === 'POST') {
      const id = parts[1]
      if (parts[2] === 'accept') return view(store.accept(id).board.id)
      if (parts[2] === 'skip') {
        store.skip(id)
        return { ok: true }
      }
      if (parts[2] === 'take-back') return view(store.takeBack(id).board.id)
    }
    const abort = new AbortController()
    res.on('close', () => !res.writableEnded && abort.abort())
    const more = await moreRoutes(services, { method, parts, url, body: () => body(req), signal: abort.signal })
    if (more !== undefined) return more
    throw new HttpError(404, 'no such endpoint')
  }

  const pick = (result: { done: boolean; skipped: number }) => ({ done: result.done, skipped: result.skipped })

  function events(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    let last = store.clock()
    res.write(`event: clock\ndata: ${last}\n\n`)
    // Another process (a chat's MCP server) may write too, so watch the shared clock.
    const timer = setInterval(() => {
      const now = store.clock()
      if (now !== last) {
        last = now
        res.write(`event: clock\ndata: ${now}\n\n`)
      }
    }, 400)
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
    req.on('close', () => {
      clearInterval(timer)
      clearInterval(ping)
    })
  }

  function page(res: ServerResponse, pathname: string): void {
    if (!webDir) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('The canvas is not built yet. Run: npm run build')
      return
    }
    const wanted = normalize(join(webDir, decodeURIComponent(pathname)))
    const file = wanted.startsWith(webDir) && existsSync(wanted) && extname(wanted) ? wanted : join(webDir, 'index.html')
    const type = TYPES[extname(file)] ?? 'application/octet-stream'
    let content: Buffer | string = readFileSync(file)
    if (file.endsWith('index.html')) {
      content = content.toString('utf8').replace('<head>', `<head><meta name="cdb-token" content="${token}">`)
    }
    res.writeHead(200, {
      'content-type': type,
      'cache-control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
    })
    res.end(content)
  }

  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    try {
      if (!allowedHosts.has(req.headers.host ?? '')) throw new HttpError(403, 'wrong host')
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (!url.pathname.startsWith('/api/')) return page(res, url.pathname)
      const given = url.pathname === '/api/events' ? url.searchParams.get('token') : req.headers['x-cdb-token']
      if (given !== token) throw new HttpError(401, 'missing or wrong token; reload the page')
      if (url.pathname === '/api/events') return events(req, res)
      const result = await api(req, res, url)
      if (result && typeof result === 'object' && 'file' in result) {
        const { file } = result as FileReply
        res.writeHead(200, { 'content-type': file.type, 'content-disposition': `attachment; filename="${file.name.replace(/[^\w.-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        return res.end(file.body)
      }
      send(200, result)
    } catch (error) {
      if (res.headersSent) return res.end()
      if (error instanceof HttpError) return send(error.status, { error: error.message })
      if (error instanceof InvalidChange) return send(400, { error: error.message })
      if (error instanceof NotFound) return send(404, { error: error.message })
      if (error instanceof ModelError) return send(502, { error: error.message })
      console.error(error)
      send(500, { error: 'something went wrong; see the server log' })
    }
  })
  server.on('close', () => planRuns.forEach(run => run.abort()))
  return { server, token }
}
