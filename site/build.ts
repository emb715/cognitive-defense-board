/**
 * Builds the docs-and-videos site into site/dist from site/content.json and the repo's Markdown.
 * Adding a video or a doc is one entry in content.json; nothing here needs to change.
 *
 *   node site/build.ts            # build
 *   node site/build.ts --serve    # build, then serve on http://localhost:4350
 *
 * Videos are copied from SITE_VIDEOS (default demo-video/) when they are there, with a poster frame
 * and their length; otherwise the page plays them from the GitHub release (videoBase).
 */
import { execFileSync } from 'node:child_process'
import { FAVICON_SVG, logoSvg } from '../packages/core/src/design/logo.ts'
import { home, marked, type StoryChapter } from './home.ts'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked, type Tokens } from 'marked'
import { TOKENS_CSS } from '../packages/core/src/design/tokens.ts'

type Video = { id: string; title: string; summary: string; file: string; poster?: number; featured?: boolean; tag?: string; doc?: string }
type Doc = { slug: string; title: string; file: string; group: string }
type Content = { name: string; tagline: string; intro: string; repo: string; videoBase: string; videos: Video[]; docs: Doc[]; story: StoryChapter[] }

const SITE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SITE, '..')
const DIST = join(SITE, 'dist')
const VIDEOS = resolve(ROOT, process.env.SITE_VIDEOS ?? 'demo-video')
const content = JSON.parse(readFileSync(join(SITE, 'content.json'), 'utf8')) as Content

rmSync(DIST, { recursive: true, force: true })
mkdirSync(join(DIST, 'media'), { recursive: true })
mkdirSync(join(DIST, 'docs'), { recursive: true })
mkdirSync(join(DIST, 'videos'), { recursive: true })
writeFileSync(join(DIST, 'tokens.css'), TOKENS_CSS) // the same tokens as the app
writeFileSync(join(DIST, 'favicon.svg'), FAVICON_SVG)
copyFileSync(join(SITE, 'style.css'), join(DIST, 'style.css'))
copyFileSync(join(SITE, 'site.js'), join(DIST, 'site.js'))
copyFileSync(join(SITE, 'home.js'), join(DIST, 'home.js'))
// Fonts the tokens name first: Geist and Geist Mono, plus Instrument Serif for the home page's accents.
mkdirSync(join(DIST, 'fonts'))
for (const [pkg, file] of [
  ['@fontsource-variable/geist', 'geist-latin-wght-normal.woff2'],
  ['@fontsource-variable/geist-mono', 'geist-mono-latin-wght-normal.woff2'],
  ['@fontsource/instrument-serif', 'instrument-serif-latin-400-normal.woff2'],
  ['@fontsource/instrument-serif', 'instrument-serif-latin-400-italic.woff2']
]) copyFileSync(join(ROOT, 'node_modules', pkg, 'files', file), join(DIST, 'fonts', file))

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

// ---- Videos: local copy, poster and length when the file is here; the release otherwise.
type Media = Video & { src: string; image: string | null; length: string | null }
const media: Media[] = content.videos.map(v => {
  const local = join(VIDEOS, v.file)
  if (!existsSync(local)) return { ...v, src: `${content.videoBase}/${v.file}`, image: null, length: null }
  copyFileSync(local, join(DIST, 'media', v.file))
  const image = `${v.id}.jpg`
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(v.poster ?? 5), '-i', local,
    '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '4', join(DIST, 'media', image)])
  const s = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', local]).toString())
  return { ...v, src: `/media/${v.file}`, image: `/media/${image}`, length: `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` }
})

// ---- Markdown: GitHub-style heading ids, links to other docs stay on the site, the rest go to GitHub.
const slug = (text: string) =>
  text.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-')
const docFor = new Map(content.docs.map(d => [normalize(d.file), d]))

function render(doc: Doc) {
  const from = dirname(doc.file)
  const headings: Array<{ depth: number; text: string; id: string }> = []
  const marked = new Marked({ gfm: true })
  marked.use({
    renderer: {
      heading(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { tokens, depth, text }: Tokens.Heading) {
        const id = slug(text)
        headings.push({ depth, text: text.replace(/[`*]/g, ''), id })
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${this.parser.parseInline(tokens)}</a></h${depth}>\n`
      },
      link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { href, tokens }: Tokens.Link) {
        const label = this.parser.parseInline(tokens)
        const video = media.find(v => href === `${content.videoBase}/${v.file}`)
        if (video) return `<a href="/videos/${video.id}.html">${label}</a>`
        if (/^(https?:|mailto:)/.test(href)) return `<a href="${esc(href)}" target="_blank" rel="noreferrer">${label}</a>`
        if (href.startsWith('#')) return `<a href="${esc(href)}">${label}</a>`
        const [path, hash] = href.split('#')
        const target = normalize(join(from, path))
        const other = docFor.get(target)
        const url = other ? `/docs/${other.slug}.html${hash ? `#${hash}` : ''}` : `${content.repo}/blob/main/${target}`
        return `<a href="${esc(url)}"${other ? '' : ' target="_blank" rel="noreferrer"'}>${label}</a>`
      },
      image({ href, text }: Tokens.Image) {
        if (/^https?:/.test(href)) return `<img src="${esc(href)}" alt="${esc(text)}">`
        const file = join(ROOT, from, href)
        if (!existsSync(file)) return ''
        const name = `doc-${relative(ROOT, file).replace(/[/\\]/g, '-')}`
        copyFileSync(file, join(DIST, 'media', name))
        return `<img src="/media/${name}" alt="${esc(text)}">`
      },
      code({ text, lang }: Tokens.Code) {
        return `<div class="code"><pre><code${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(text)}</code></pre><button class="code-copy" type="button" aria-label="Copy">Copy</button></div>\n`
      }
    }
  })
  const html = marked.parse(readFileSync(join(ROOT, doc.file), 'utf8')) as string
  return { html, headings }
}

// ---- Page parts.
const icon = {
  play: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4 2.8v10.4a.6.6 0 0 0 .9.5l8.3-5.2a.6.6 0 0 0 0-1L4.9 2.3a.6.6 0 0 0-.9.5Z"/></svg>',
  arrow: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" d="M3 8h10M9 4l4 4-4 4"/></svg>',
  github: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.5 15.6c.4 0 .5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.4.7 0-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.4 7.4 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.7-3.6 3.9.3.3.5.8.5 1.5v2.2c0 .2.1.5.6.4A8 8 0 0 0 8 0Z"/></svg>',
  logo: logoSvg(22)
}

function page(title: string, active: 'home' | 'videos' | 'docs', body: string, description = content.tagline) {
  const link = (href: string, label: string, key: string) => `<a class="nav-link${active === key ? ' is-active' : ''}" href="${href}">${label}</a>`
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/tokens.css">
<link rel="preload" href="/fonts/geist-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css">
</head>
<body${active === 'home' ? ' class="is-home"' : ''}>
<header class="nav">
  <div class="nav-inner">
    <a class="brand" href="/">${icon.logo}<span>${esc(content.name)}</span></a>
    <nav class="nav-links">
      ${link('/videos/', 'Videos', 'videos')}
      ${link('/docs/getting-started.html', 'Docs', 'docs')}
      <a class="nav-link" href="${content.repo}" target="_blank" rel="noreferrer">${icon.github}<span class="sr-only">GitHub</span></a>
    </nav>
  </div>
</header>
${body}
<footer class="footer">
  <div class="footer-inner">
    <span>${esc(content.name)}</span>
    <span class="footer-muted">Local-first. Nothing calls the model until you ask.</span>
  </div>
</footer>
<script src="/site.js"></script>
</body>
</html>
`
}

const thumb = (v: Media) =>
  v.image ? `<img src="${v.image}" alt="" loading="lazy">` : '<div class="thumb-blank"></div>'

const card = (v: Media) => `<a class="video-card" href="/videos/${v.id}.html">
  <div class="thumb" data-preview="${esc(v.src)}">
    ${thumb(v)}
    ${v.length ? `<span class="thumb-length">${v.length}</span>` : ''}
    <span class="thumb-play">${icon.play}</span>
  </div>
  <div class="video-card-body">
    ${v.tag ? `<span class="pill">${esc(v.tag)}</span>` : ''}
    <h3>${esc(v.title)}</h3>
    <p>${esc(v.summary)}</p>
  </div>
</a>`

const player = (v: Media) =>
  `<div class="player"><video controls playsinline preload="metadata"${v.image ? ` poster="${v.image}"` : ''} src="${esc(v.src)}"></video></div>`

const docHref = (doc?: string) => {
  if (!doc) return null
  const [s, hash] = doc.split('#')
  return `/docs/${s}.html${hash ? `#${hash}` : ''}`
}

// ---- Home.
const featured = media.find(v => v.featured) ?? media[0]
const clips = media.filter(v => v !== featured)
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
const commands = [...readme.matchAll(/```bash\n(npm [^\n]+)\n```/g)].map(m => m[1]).slice(0, 4)

writeFileSync(join(DIST, 'index.html'), page(content.name, 'home', home({
  tagline: content.tagline,
  intro: content.intro,
  tour: featured,
  story: content.story,
  clips,
  commands,
  arrow: icon.arrow,
  play: icon.play
})))

// ---- Videos.
const clipCard = (v: Media, i: number) => `<a class="clip-card" href="/videos/${v.id}.html" data-reveal style="--i:${i % 3}">
  <div class="thumb" data-preview="${esc(v.src)}">${thumb(v)}${v.length ? `<span class="thumb-length">${v.length}</span>` : ''}<span class="thumb-play">${icon.play}</span></div>
  <span class="clip-n">${String(i + 1).padStart(2, '0')}${v.tag ? ` · ${esc(v.tag)}` : ''}</span>
  <h3>${esc(v.title)}</h3>
  <p>${esc(v.summary)}</p>
</a>`

writeFileSync(join(DIST, 'videos', 'index.html'), page(`Videos · ${content.name}`, 'videos', `
<main class="vids">
  <header class="page-head" data-reveal>
    <p class="kicker">Videos</p>
    <h1>See it <span class="serif">work.</span></h1>
    <p>Recorded from real runs, with real model calls, on a made-up repository. Voice by a local model.</p>
  </header>
  <a class="vids-feature" href="/videos/${featured.id}.html" data-reveal>
    <div class="thumb" data-preview="${esc(featured.src)}">${thumb(featured)}<span class="thumb-play">${icon.play}</span></div>
    <div class="vids-feature-body">
      <span class="clip-n">The tour${featured.length ? ` · ${featured.length}` : ''}</span>
      <h2>${esc(featured.title)}</h2>
      <p>${esc(featured.summary)}</p>
      <span class="button button-primary">${icon.play} Watch</span>
    </div>
  </a>
  <h2 class="kicker vids-label">Each part, in under a minute</h2>
  <div class="vids-grid">${clips.map(clipCard).join('\n')}</div>
</main>`))

for (const v of media) {
  const others = media.filter(o => o !== v)
  const doc = docHref(v.doc)
  const chapters = v.featured ? content.story : []
  const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  writeFileSync(join(DIST, 'videos', `${v.id}.html`), page(`${v.title} · ${content.name}`, 'videos', `
<main class="watch">
  <div class="watch-main">
    <a class="back" href="/videos/">← All videos</a>
    ${player(v)}
    <div class="watch-meta">
      <p class="kicker">${esc(v.tag ?? 'The tour')}${v.length ? ` · ${v.length}` : ''}</p>
      <h1>${esc(v.title)}</h1>
      <p>${esc(v.summary)}</p>
      <div class="watch-actions">
        ${doc ? `<a class="button" href="${doc}">Read about it ${icon.arrow}</a>` : ''}
        <a class="button button-ghost" href="${esc(v.src)}" download>Download</a>
      </div>
    </div>
  </div>
  <aside class="watch-side">
    ${chapters.length ? `<h2 class="kicker">Chapters</h2><ol class="chapters">${chapters.map(c => `<li><button type="button" data-seek="${c.at}"><span>${fmt(c.at)}</span>${esc(c.title)}</button></li>`).join('')}</ol>` : ''}
    <h2 class="kicker">More videos</h2>
    ${others.map(o => `<a class="next-item" href="/videos/${o.id}.html"><div class="thumb">${thumb(o)}${o.length ? `<span class="thumb-length">${o.length}</span>` : ''}</div><div><h3>${esc(o.title)}</h3><p>${esc(o.tag ?? 'The tour')}</p></div></a>`).join('\n')}
  </aside>
</main>`, v.summary))
}

// ---- Docs.
const groups = [...new Set(content.docs.map(d => d.group))]
for (const doc of content.docs) {
  const { html, headings } = render(doc)
  const sidebar = groups.map(g => `<div class="doc-group"><p class="doc-group-label">${esc(g)}</p>${content.docs
    .filter(d => d.group === g)
    .map(d => `<a class="doc-link${d === doc ? ' is-active' : ''}"${d === doc ? ' aria-current="page"' : ''} href="/docs/${d.slug}.html">${esc(d.title)}</a>`)
    .join('')}</div>`).join('')
  const toc = headings.filter(h => h.depth === 2)
  const index = content.docs.indexOf(doc)
  const prev = content.docs[index - 1]
  const next = content.docs[index + 1]
  writeFileSync(join(DIST, 'docs', `${doc.slug}.html`), page(`${doc.title} · ${content.name}`, 'docs', `
<main class="doc">
  <nav class="doc-nav" aria-label="Docs">
    ${sidebar}
    <a class="doc-video" href="/videos/${featured.id}.html">
      <div class="thumb">${thumb(featured)}<span class="thumb-play">${icon.play}</span></div>
      <span>Watch the tour${featured.length ? ` <em>${featured.length}</em>` : ''}</span>
    </a>
    <div class="doc-out">
      <a href="/videos/">All videos ${icon.arrow}</a>
      <a href="${content.repo}" target="_blank" rel="noreferrer">GitHub ${icon.arrow}</a>
    </div>
  </nav>
  <article class="prose">
    <p class="kicker doc-kicker">${esc(doc.group)} · ${Math.max(1, Math.round(html.replace(/<[^>]+>/g, ' ').split(/\s+/).length / 230))} min read</p>
    ${html}
    <div class="doc-pager">
      ${prev ? `<a class="pager" href="/docs/${prev.slug}.html"><span>Previous</span>${esc(prev.title)}</a>` : '<span></span>'}
      ${next ? `<a class="pager pager-next" href="/docs/${next.slug}.html"><span>Next</span>${esc(next.title)}</a>` : ''}
    </div>
    <a class="doc-edit" href="${content.repo}/blob/main/${doc.file}" target="_blank" rel="noreferrer">Edit this page on GitHub</a>
  </article>
  <aside class="toc">${toc.length ? `<h4>On this page</h4>${toc.map(h => `<a href="#${h.id}">${esc(h.text)}</a>`).join('')}` : ''}</aside>
</main>`))
}
cpSync(join(DIST, 'docs', `${content.docs[0].slug}.html`), join(DIST, 'docs', 'index.html'))

console.log(`site/dist: ${media.length} videos (${media.filter(v => v.image).length} local), ${content.docs.length} docs`)

// ---- A small static server, for looking at it.
if (process.argv.includes('--serve')) {
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
  const port = Number(process.env.PORT ?? 4350)
  createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    if (path.endsWith('/')) path += 'index.html'
    const file = normalize(join(DIST, path))
    if (!file.startsWith(DIST) || !existsSync(file)) {
      res.writeHead(404).end('Not found')
      return
    }
    const body = readFileSync(file)
    const type = types[extname(file)] ?? 'application/octet-stream'
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/)
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Number(range[2]) : body.length - 1
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${body.length}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 })
      res.end(body.subarray(start, end + 1))
      return
    }
    res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes' }).end(body)
  }).listen(port, () => console.log(`http://localhost:${port}`))
}
