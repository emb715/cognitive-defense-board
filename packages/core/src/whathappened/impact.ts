import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { posix, sep } from 'node:path'
import { areaOf } from './analyze.ts'

/**
 * The system impact of a change, without a model: which code outside the change depends on what
 * the change touched. It reads a snapshot of the change's last commit, finds the definitions that
 * sit inside the changed hunks (language-agnostic regexes keyed by extension), then scans every
 * text file once for whole-word uses of those names and for import-like lines that point at the
 * changed files. Everything is text matching: it finds candidates, not proofs.
 */

export type ChangedFile = {
  path: string
  status: 'A' | 'M' | 'D' | 'R'
  oldPath?: string
  hunks: Array<{ newStart: number; newLines: number; oldStart: number; oldLines: number }>
  /** The file_change record id. */
  evidence: string
}
export type ChangedSymbol = { name: string; kind: string; path: string; line: number; evidence: string }
export type Dependent = {
  path: string
  line: number
  area: string
  /** The referencing line, trimmed, at most 200 chars. */
  text: string
}
export type ImpactReport = {
  symbols: Array<ChangedSymbol & { usedBy: Dependent[]; usedByCount: number }>
  importers: Array<{ file: string; evidence: string; importedBy: Dependent[] }>
  /** Areas outside the change that depend on it, most dependents first. */
  areas: Array<{ area: string; dependents: number; via: string[] }>
  scanned: { files: number; bytes: number; truncated: boolean }
}
export type ImpactOptions = {
  maxFiles?: number
  maxBytes?: number
  maxUsesPerSymbol?: number
  maxSymbols?: number
  /** Unchanged context lines git put around each hunk (default 3, git's default); trimmed off. */
  contextLines?: number
}

const FILE_BYTES = 512 * 1024
const SNIFF_BYTES = 8 * 1024
const MARKER = '.cdb-snapshot.json'
const SKIP_DIRS = new Set(['.git', 'node_modules'])
const BATCH = 200

// ---------------------------------------------------------------------------------------------
// Definitions

type Pattern = { re: RegExp; kind?: string }

const RS_VIS = String.raw`(?:pub(?:\s*\([^)]*\))?\s+)?`
const RUST: Pattern[] = [
  { re: new RegExp(String.raw`^${RS_VIS}(?:(?:const|async|unsafe|default|extern(?:\s+"[^"]*")?)\s+)*fn\s+(?<n>[A-Za-z_]\w*)`), kind: 'fn' },
  { re: new RegExp(String.raw`^${RS_VIS}(?<k>struct|enum|trait|type|union)\s+(?<n>[A-Za-z_]\w*)`) },
  { re: new RegExp(String.raw`^${RS_VIS}(?<k>const|static)\s+(?:mut\s+)?(?<n>[A-Za-z_]\w*)\s*:`) },
  { re: new RegExp(String.raw`^${RS_VIS}(?<k>mod)\s+(?<n>[A-Za-z_]\w*)`) },
  { re: /^(?:#\[macro_export\]\s*)?macro_rules!\s*(?<n>[A-Za-z_]\w*)/, kind: 'macro' },
  { re: /^(?:unsafe\s+)?impl\b(?:\s*<[^{]*?>)?\s+(?:(?:[\w:]+)(?:<[^{]*?>)?\s+for\s+)?(?:\w+::)*(?<n>[A-Za-z_]\w*)/, kind: 'impl' },
]

const TS: Pattern[] = [
  { re: /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*(?<n>[A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:const\s+)?(?<k>class|interface|enum)\s+(?<n>[A-Za-z_$][\w$]*)/ },
  { re: /^(?:export\s+)?(?:declare\s+)?(?<k>type)\s+(?<n>[A-Za-z_$][\w$]*)\s*[=<]/ },
  { re: /^(?:export\s+)?(?:declare\s+)?(?<k>const|let|var)\s+(?<n>[A-Za-z_$][\w$]*)\s*[:=]/ },
]
/** A class member written as `name(params) {`; only counted when the enclosing block is a class. */
const TS_METHOD = /^\s+(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set)\s+)*\*?(?<n>[A-Za-z_$#][\w$]*)\s*(?:<[^>]*>)?\s*\([^()]*\)\s*(?::[^={}]*)?\{\s*$/

const PY: Pattern[] = [
  { re: /^\s*(?:async\s+)?def\s+(?<n>\w+)/, kind: 'def' },
  { re: /^\s*class\s+(?<n>\w+)/, kind: 'class' },
]

const GO: Pattern[] = [
  { re: /^func\s+(?:\([^)]*\)\s*)?(?<n>\w+)/, kind: 'func' },
  { re: /^(?<k>type|const|var)\s+(?<n>\w+)/ },
]

const GD: Pattern[] = [
  { re: /^\s*(?:static\s+)?func\s+(?<n>\w+)/, kind: 'func' },
  { re: /^(?<k>class_name|class|signal|const|enum)\s+(?<n>\w+)/ },
  { re: /^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?(?<k>var)\s+(?<n>\w+)/ },
]

const JVM_MODS = String.raw`(?:(?:public|private|protected|internal|static|sealed|abstract|partial|final|open|data|readonly|ref|unsafe|new|inner|enum|annotation|value|virtual|override|async|extern|synchronized|native|suspend|inline|operator|const|lateinit)\s+)`
const JVM: Pattern[] = [
  { re: new RegExp(String.raw`^${JVM_MODS}*(?<k>class|interface|record|struct|enum|object)\s+(?:(?:class|struct)\s+)?(?<n>\w+)`) },
  { re: new RegExp(String.raw`^${JVM_MODS}*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(?<n>\w+)\s*\(`), kind: 'fun' },
  { re: new RegExp(String.raw`^${JVM_MODS}+(?:[\w<>\[\],.?]+\s+)+(?<n>\w+)\s*(?:<[^>]*>)?\s*\(`), kind: 'method' },
  { re: new RegExp(String.raw`^${JVM_MODS}+(?:[\w<>\[\],.?]+\s+)+(?<n>\w+)\s*(?:\{|=>)`), kind: 'property' },
]
/** Kotlin also declares members with val/var (in C# and Java, `var` is a local). */
const KOTLIN: Pattern[] = [...JVM, { re: new RegExp(String.raw`^${JVM_MODS}*(?<k>val|var)\s+(?<n>\w+)`) }]

const VB: Pattern[] = [
  { re: /^(?:(?:public|private|friend|global|static)\s+)*(?:declare\s+)?(?<k>sub|function|property\s+(?:get|let|set))\s+(?<n>\w+)/i },
  { re: /^(?:(?:public|private|global)\s+)?(?<k>type|enum)\s+(?<n>\w+)/i },
  { re: /^(?:public|private|global)\s+(?:(?<k>const)\s+)?(?<n>\w+)\s*(?:\s+as\b|=)/i, kind: 'var' },
]

const SQL: Pattern[] = [
  {
    re: /^\s*create\s+(?:or\s+replace\s+)?(?:(?:unique|temp|temporary|virtual|materialized)\s+)*(?<k>table|view|index|function|procedure|trigger)\s+(?:if\s+not\s+exists\s+)?(?:[\w"`[\]]+\.)?["`[]?(?<n>\w+)/i,
  },
]

const VB_EXT = new Set(['bas', 'cls', 'frm'])
const TS_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'])
const PATTERNS: Record<string, Pattern[]> = {
  rs: RUST,
  py: PY,
  go: GO,
  gd: GD,
  cs: JVM,
  java: JVM,
  kt: KOTLIN,
  kts: KOTLIN,
  sql: SQL,
  ...Object.fromEntries([...TS_EXT].map(e => [e, TS])),
  ...Object.fromEntries([...VB_EXT].map(e => [e, VB])),
}

/** Names too common to mean anything when matched as text. Compared lower-cased. */
const COMMON = new Set(
  (
    'new get set run main test tests init update default from into data value values item items list self this type name key id len add put map ' +
    'all any one ok err error result string str int bool args config options opts state index count size start end next prev clear reset load save ' +
    'read write open close apply call handle process render build create delete remove insert find filter sort push pop clone fmt drop to_string ' +
    'from_str setup ready _ready _process _init _physics_process _input _draw constructor tostring equals hashcode dispose class function return ' +
    'if for while switch catch else match loop case async await yield super static public private protected void none null true false ' +
    'parse format compare equals display debug'
  ).split(' '),
)

const ext = (path: string) => {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}
const noExt = (path: string) => {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  return dot > slash + 1 ? path.slice(0, dot) : path
}
const stem = (path: string) => noExt(path.slice(path.lastIndexOf('/') + 1))

type Range = { from: number; to: number }
/**
 * The changed lines of each hunk in the new file. Hunks carry `contextLines` of unchanged context
 * on each side, which are trimmed: a hunk with no old side (a new file, or a -U0 diff) is kept
 * whole, one that starts at line 1 has no leading context to trim, and the trimmed range is never
 * shorter than the net lines added. Without the diff text this is an estimate.
 */
const rangesOf = (hunks: ChangedFile['hunks'], context: number): Range[] =>
  hunks
    .filter(h => h.newLines > 0)
    .map(h => {
      const end = h.newStart + h.newLines - 1
      if (h.oldLines === 0 || context === 0) return { from: h.newStart, to: end }
      const from = h.newStart > 1 ? h.newStart + context : h.newStart
      const to = Math.max(end - context, from + Math.max(0, h.newLines - h.oldLines) - 1)
      return { from, to: Math.min(to, end) }
    })
    .filter(r => r.to >= r.from)
const inRanges = (ranges: Range[] | undefined, line: number) => !!ranges && ranges.some(r => line >= r.from && line <= r.to)

/** Whether line `i` (0-based) sits directly inside a class body: the nearest less-indented line opens a class. */
function insideClass(lines: string[], i: number): boolean {
  const indent = (s: string) => s.length - s.trimStart().length
  const own = indent(lines[i]!)
  for (let j = i - 1; j >= 0 && i - j < 5000; j--) {
    const l = lines[j]!
    if (!l.trim()) continue
    if (indent(l) < own) return /\bclass\b/.test(l) && /\{\s*$/.test(l)
  }
  return false
}

/** Whether a single line defines `name` itself: a homonym elsewhere, not a use of the changed one. */
function definesName(line: string, name: string, kindExt: string, caseless: boolean): boolean {
  const t = line.trimStart()
  const same = (n: string | undefined) => !!n && (caseless ? n.toLowerCase() === name.toLowerCase() : n === name)
  for (const p of PATTERNS[kindExt] ?? []) if (same(p.re.exec(t)?.groups?.n)) return true
  return TS_EXT.has(kindExt) && same(TS_METHOD.exec(line)?.groups?.n)
}

function definitionAt(lines: string[], i: number, kindExt: string): { name: string; kind: string } | null {
  const raw = lines[i]!
  const line = raw.trimStart()
  for (const p of PATTERNS[kindExt] ?? []) {
    // GDScript members (var/const/signal...) count only at the top level; locals are indented.
    if (kindExt === 'gd' && p !== GD[0] && raw !== line) continue
    const m = p.re.exec(line)
    if (m?.groups?.n) return { name: m.groups.n, kind: (m.groups.k ?? p.kind ?? 'def').toLowerCase().replace(/\s+/g, ' ') }
  }
  if (TS_EXT.has(kindExt)) {
    const m = TS_METHOD.exec(raw)
    if (m?.groups?.n && !COMMON.has(m.groups.n.toLowerCase()) && insideClass(lines, i)) return { name: m.groups.n, kind: 'method' }
  }
  return null
}

type Candidate = ChangedSymbol & { score: number }

/** Test code: its helpers are rarely what other code depends on, so they come last in the budget. */
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|spec)\/|[._-](?:test|spec)\.\w+$|Tests?\.\w+$|_test\.\w+$|(?:^|\/)test_[^/]*$/

/** Definitions inside the new range of each hunk, best first, one per name. */
function changedSymbols(root: string, changed: ChangedFile[], maxSymbols: number, ranges: Map<string, Range[]>): Candidate[] {
  const found = new Map<string, Candidate>()
  const seenPaths = new Set<string>()
  for (const file of changed) {
    if (file.status === 'D' || seenPaths.has(file.path)) continue
    seenPaths.add(file.path)
    const e = ext(file.path)
    if (!PATTERNS[e]) continue
    const content = readText(root, file.path)
    if (content === null) continue
    const lines = content.split('\n')
    const fileRanges = ranges.get(file.path) ?? []
    const evidence = changed.find(c => c.path === file.path && c.status !== 'D' && c.hunks.length)?.evidence ?? file.evidence
    for (const r of fileRanges) {
      for (let n = r.from; n <= Math.min(r.to, lines.length); n++) {
        const def = definitionAt(lines, n - 1, e)
        if (!def || def.name.length < 3 || COMMON.has(def.name.toLowerCase())) continue
        // `mod x;` only declares a file module; who depends on that file is what importers report.
        // Rust module names are skipped: `mod x;` only declares a file module (importers report who
        // depends on that file), and names like `msg` or `tests` are reused as paths everywhere.
        if (def.kind === 'mod') continue
        // Score: changed lines from the definition to the next 30 lines (its body, roughly).
        let score = 0
        for (let k = n; k < n + 30; k++) if (inRanges(fileRanges, k)) score++
        const prev = found.get(def.name)
        if (!prev || score > prev.score) found.set(def.name, { name: def.name, kind: def.kind, path: file.path, line: n, evidence, score })
      }
    }
  }
  // Breadth first: every changed file's best definition before any file's second best, so one
  // large new file cannot take the whole budget.
  const ranked = [...found.values()].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line)
  const rank = new Map<Candidate, number>()
  const perFile = new Map<string, number>()
  for (const c of ranked) {
    const r = perFile.get(c.path) ?? 0
    rank.set(c, r)
    perFile.set(c.path, r + 1)
  }
  const isTest = (c: Candidate) => (TEST_PATH.test(c.path) ? 1 : 0)
  return ranked
    .sort((a, b) => isTest(a) - isTest(b) || rank.get(a)! - rank.get(b)! || b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line)
    .slice(0, maxSymbols)
}

// ---------------------------------------------------------------------------------------------
// Files

function readText(root: string, rel: string): string | null {
  try {
    const abs = root + sep + rel.split('/').join(sep)
    if (lstatSync(abs).isSymbolicLink() && !within(root, abs)) return null
    const buf = readFileSync(abs)
    if (buf.length > FILE_BYTES || isBinary(buf)) return null
    return buf.toString('utf8')
  } catch {
    return null
  }
}

const isBinary = (buf: Buffer) => buf.subarray(0, SNIFF_BYTES).includes(0)

function within(root: string, abs: string): boolean {
  try {
    const real = realpathSync(abs)
    const realRoot = realpathSync(root)
    return real === realRoot || real.startsWith(realRoot + sep)
  } catch {
    return false
  }
}

/** Every regular file under root (relative, '/'-separated, sorted), without following symlinks out of root. */
function listFiles(root: string, limit: number): { files: string[]; more: boolean } {
  const files: string[] = []
  const stack = ['']
  while (stack.length) {
    const dir = stack.pop()!
    let entries
    try {
      entries = readdirSync(dir ? root + sep + dir.split('/').join(sep) : root, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    const subdirs: string[] = []
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) subdirs.push(rel)
      } else if (entry.isFile()) {
        if (entry.name !== MARKER) files.push(rel)
      } else if (entry.isSymbolicLink()) {
        // Followed only when it lands inside root, and only to files (a linked directory could loop).
        const abs = root + sep + rel.split('/').join(sep)
        try {
          if (within(root, abs) && statSync(abs).isFile()) files.push(rel)
        } catch {}
      }
      if (files.length > limit) return { files: files.sort(), more: true }
    }
    stack.push(...subdirs)
  }
  return { files: files.sort(), more: false }
}

/** Offsets of each line start, built only for files that match something. */
class Lines {
  private starts: number[] | null = null
  private readonly content: string
  constructor(content: string) {
    this.content = content
  }
  private index(): number[] {
    if (this.starts) return this.starts
    const starts = [0]
    let i = -1
    while ((i = this.content.indexOf('\n', i + 1)) !== -1) starts.push(i + 1)
    return (this.starts = starts)
  }
  /** 1-based line of an offset. */
  lineOf(offset: number): number {
    const s = this.index()
    let lo = 0
    let hi = s.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (s[mid]! <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  text(line: number): string {
    const s = this.index()
    if (line < 1 || line > s.length) return ''
    const from = s[line - 1]!
    const to = line < s.length ? s[line]! - 1 : this.content.length
    return this.content.slice(from, to)
  }
}

const trimmed = (s: string) => s.replace(/\r$/, '').trim().slice(0, 200)

/**
 * Heuristic: a line that starts like a comment (//, #, --, /*, *, and ' in VB files) is not a use.
 * It misses trailing comments and block-comment bodies without a leading *, and treats `#[attr]`,
 * `#include` and `#region` lines as comments, which is fine for use counting.
 */
const looksLikeComment = (t: string, vb = false) => /^(?:\/\/|#|--|\/\*|\*)/.test(t) || (vb && /^(?:'|rem\b)/i.test(t))

// ---------------------------------------------------------------------------------------------
// Imports

type Crate = { ident: string; src: string }

function cratesFrom(root: string, files: string[]): Crate[] {
  const crates: Crate[] = []
  for (const f of files) {
    if (!f.endsWith('Cargo.toml') || (f !== 'Cargo.toml' && !f.endsWith('/Cargo.toml'))) continue
    const text = readText(root, f)
    if (!text) continue
    const name = /\[lib\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(text)?.[1]
    if (!name) continue
    const dir = posix.dirname(f)
    crates.push({ ident: name.replace(/-/g, '_'), src: dir === '.' ? 'src' : `${dir}/src` })
  }
  return crates
}

/** Expand a Rust use tree (`a::{b, c::{d, e}}`) into paths. */
function expandUse(tree: string): string[][] {
  const s = tree.replace(/\s+/g, '')
  const open = s.indexOf('{')
  if (open === -1) {
    const path = s.replace(/as\w+$/, '').replace(/::\*$/, '')
    return path ? [path.split('::').filter(Boolean)] : []
  }
  const prefix = s.slice(0, open).replace(/::$/, '').split('::').filter(Boolean)
  let depth = 0
  let close = s.length
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) {
      close = i
      break
    }
  }
  const parts: string[] = []
  let cur = ''
  depth = 0
  for (const ch of s.slice(open + 1, close)) {
    if (ch === '{') depth++
    if (ch === '}') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  parts.push(cur)
  const out: string[][] = []
  for (const part of parts) {
    if (!part || part === 'self') {
      out.push(prefix)
      continue
    }
    for (const sub of expandUse(part)) out.push([...prefix, ...sub])
  }
  return out
}

/** The directory that holds a Rust file's child modules. */
const rustModuleDir = (file: string) => {
  const dir = posix.dirname(file)
  const base = file.slice(file.lastIndexOf('/') + 1)
  const d = dir === '.' ? '' : dir
  return base === 'lib.rs' || base === 'main.rs' || base === 'mod.rs' ? d : d ? `${d}/${stem(file)}` : stem(file)
}

type Targets = {
  /** Path without extension → changed file path (new path; old paths of renames point at it too). */
  byNoExt: Map<string, string>
  /** Full path → changed file path. */
  byPath: Map<string, string>
}

const segSuffix = (path: string, suffix: string) => path === suffix || path.endsWith('/' + suffix)

function resolveSpec(spec: string, importer: string, targets: Targets, { stripExt }: { stripExt: boolean }): string[] {
  let s = spec.replace(/^res:\/\//, '').replace(/[?#].*$/, '')
  if (!s) return []
  const relative = s.startsWith('./') || s.startsWith('../')
  if (relative) {
    const dir = posix.dirname(importer)
    s = posix.normalize(posix.join(dir === '.' ? '' : dir, s))
    if (s.startsWith('../')) return []
  }
  const hits = new Set<string>()
  const key = stripExt ? noExt(s) : s
  const map = stripExt ? targets.byNoExt : targets.byPath
  if (relative || spec.startsWith('res://')) {
    for (const [k, file] of map) if (relative ? k === key || (stripExt && k === `${key}/index`) : segSuffix(k, key)) hits.add(file)
  } else if (key.includes('/')) {
    // A bare specifier: only a match when all of its (2+) segments are the tail of the changed path.
    for (const [k, file] of map) if (segSuffix(k, key) || (stripExt && segSuffix(k, `${key}/index`))) hits.add(file)
  } else if (!stripExt) {
    for (const [k, file] of map) if (segSuffix(k, key)) hits.add(file)
  }
  return [...hits]
}

function rustUseTargets(statement: string, importer: string, crates: Crate[], targets: Targets): string[] {
  const m = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+([^;]+);?/.exec(statement)
  if (!m) return []
  const hits = new Set<string>()
  const ownCrate = crates.filter(c => importer.startsWith(c.src.replace(/src$/, ''))).sort((a, b) => b.src.length - a.src.length)[0]
  const ownSrc = ownCrate?.src ?? (/^(.*\/)?src\//.exec(importer)?.[0]?.replace(/\/$/, '') ?? null)
  for (const path of expandUse(m[1]!.replace(/^::/, ''))) {
    if (path.length < 2) continue
    let base: string | null
    let rest: string[]
    const head = path[0]!
    if (head === 'crate') {
      base = ownSrc
      rest = path.slice(1)
    } else if (head === 'self' || head === 'super') {
      base = rustModuleDir(importer)
      let i = 0
      while (path[i] === 'super') {
        base = posix.dirname(base) === '.' ? '' : posix.dirname(base)
        i++
      }
      if (path[i] === 'self') i++
      rest = path.slice(i)
    } else {
      const crate = crates.find(c => c.ident === head)
      // 2018-edition paths may also name a child module directly (`use quest::Quest` in lib.rs).
      base = crate ? crate.src : rustModuleDir(importer)
      rest = crate ? path.slice(1) : path
    }
    if (base === null) continue
    for (let k = 1; k <= rest.length; k++) {
      const mod = [base, ...rest.slice(0, k)].filter(Boolean).join('/')
      const file = targets.byPath.get(`${mod}.rs`) ?? targets.byPath.get(`${mod}/mod.rs`)
      if (file) hits.add(file)
    }
  }
  return [...hits]
}

function rustModTargets(line: string, importer: string, targets: Targets): string[] {
  const m = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(line)
  if (!m) return []
  const dir = rustModuleDir(importer)
  const mod = dir ? `${dir}/${m[1]}` : m[1]!
  const file = targets.byPath.get(`${mod}.rs`) ?? targets.byPath.get(`${mod}/mod.rs`)
  return file ? [file] : []
}

function pythonTargets(line: string, importer: string, targets: Targets): string[] {
  const specs: string[] = []
  const from = /^\s*from\s+(\.*)([\w.]*)\s+import\s+\(?([\w\s,]+)/.exec(line)
  const imp = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/.exec(line)
  const toPath = (dots: string, dotted: string) => {
    const tail = dotted.split('.').filter(Boolean).join('/')
    if (!dots) return tail
    let dir = posix.dirname(importer)
    for (let i = 1; i < dots.length; i++) dir = posix.dirname(dir)
    return (dir === '.' ? '' : dir + '/') + tail
  }
  const relative: boolean[] = []
  if (from) {
    const base = toPath(from[1]!, from[2]!)
    specs.push(base)
    relative.push(!!from[1])
    for (const name of from[3]!.split(',').map(s => s.trim().split(/\s+/)[0]!).filter(Boolean)) {
      specs.push(base ? `${base}/${name}` : name)
      relative.push(!!from[1])
    }
  } else if (imp) {
    for (const d of imp[1]!.split(',')) {
      specs.push(toPath('', d.trim()))
      relative.push(false)
    }
  }
  const hits = new Set<string>()
  specs.forEach((spec, i) => {
    if (!spec) return
    for (const [k, file] of targets.byNoExt) {
      if (!file.endsWith('.py')) continue
      const mod = k.replace(/\/__init__$/, '')
      if (relative[i] ? mod === spec.replace(/\/$/, '') : segSuffix(mod, spec)) hits.add(file)
    }
  })
  return [...hits]
}

const IMPORT_WORD = /\b(?:import|from|use|mod|require|preload|load|include|extends)\b/g

function importTargets(content: string, lines: Lines, importer: string, crates: Crate[], targets: Targets): Array<{ line: number; file: string }> {
  const e = ext(importer)
  const out: Array<{ line: number; file: string }> = []
  const done = new Set<number>()
  IMPORT_WORD.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = IMPORT_WORD.exec(content))) {
    const n = lines.lineOf(m.index)
    if (done.has(n)) continue
    done.add(n)
    const text = lines.text(n)
    if (looksLikeComment(text.trim()) && !/^\s*#\s*include/.test(text)) continue
    let files: string[] = []
    if (TS_EXT.has(e) || e === 'vue' || e === 'svelte') {
      const specs = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*|\b(?:require|import)\s*\(\s*)['"]([^'"]+)['"]/g)].map(x => x[1]!)
      files = specs.flatMap(s => resolveSpec(s, importer, targets, { stripExt: true }))
    } else if (e === 'rs') {
      if (/^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s/.test(text)) files = rustModTargets(text, importer, targets)
      else if (/^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s/.test(text)) {
        let statement = text
        for (let k = n + 1; !statement.includes(';') && k < n + 40; k++) statement += '\n' + lines.text(k)
        files = rustUseTargets(statement, importer, crates, targets)
      }
    } else if (e === 'py') {
      files = pythonTargets(text, importer, targets)
    } else if (e === 'gd' || e === 'tscn' || e === 'tres') {
      const specs = [...text.matchAll(/(?:\b(?:preload|load)\s*\(\s*|\bextends\s+)["']([^"']+)["']/g)].map(x => x[1]!)
      files = specs.flatMap(s => resolveSpec(s, importer, targets, { stripExt: false }))
    } else if (/^(?:c|cc|cpp|cxx|h|hh|hpp|hxx|m|mm)$/.test(e)) {
      const inc = /^\s*#\s*include\s*"([^"]+)"/.exec(text)
      if (inc) {
        const rel = resolveSpec(inc[1]!.startsWith('.') ? inc[1]! : `./${inc[1]}`, importer, targets, { stripExt: false })
        files = rel.length ? rel : resolveSpec(inc[1]!, importer, targets, { stripExt: false })
      }
    }
    for (const file of files) if (file !== importer) out.push({ line: n, file })
  }
  return out
}

// ---------------------------------------------------------------------------------------------

const escape = (s: string) => s.replace(/[$]/g, '\\$')

/**
 * Which file extensions can use a symbol defined in a given extension. Uses are only counted in
 * the same language family, so a Python `quest` does not match the Rust module path `quest::`.
 * Godot scenes and C# scripts see GDScript names; SQL names are visible from any code file.
 * Docs and data files (md, json, toml...) never count as dependents.
 */
const FAMILIES: string[][] = [
  ['rs'],
  [...TS_EXT, 'vue', 'svelte', 'html'],
  ['py', 'pyi'],
  ['go'],
  ['gd', 'tscn', 'tres', 'godot', 'cs'],
  ['cs', 'java', 'kt', 'kts', 'scala'],
  ['bas', 'cls', 'frm', 'ctl'],
  ['c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp', 'hxx', 'm', 'mm'],
]
const ALL_CODE = new Set([...FAMILIES.flat(), 'sql'])
const usableCache = new Map<string, Set<string>>()
function usableFrom(defExt: string): Set<string> {
  let set = usableCache.get(defExt)
  if (!set) {
    set = defExt === 'sql' ? ALL_CODE : new Set(FAMILIES.filter(f => f.includes(defExt)).flat())
    usableCache.set(defExt, set)
  }
  return set
}

export async function impactOf(root: string, changed: ChangedFile[], options: ImpactOptions = {}): Promise<ImpactReport> {
  const maxFiles = options.maxFiles ?? 20_000
  const maxBytes = options.maxBytes ?? 150 * 1024 * 1024
  const maxUses = options.maxUsesPerSymbol ?? 25
  const maxSymbols = options.maxSymbols ?? 60

  const live = changed.filter(c => c.status !== 'D')
  const ranges = new Map<string, Range[]>()
  const context = options.contextLines ?? 3
  for (const c of live) ranges.set(c.path, [...(ranges.get(c.path) ?? []), ...rangesOf(c.hunks, context)])
  const ownFiles = new Set(changed.flatMap(c => (c.oldPath ? [c.path, c.oldPath] : [c.path])))

  const targets: Targets = { byNoExt: new Map(), byPath: new Map() }
  const evidenceOf = new Map<string, string>()
  for (const c of live) {
    for (const p of c.oldPath ? [c.path, c.oldPath] : [c.path]) {
      targets.byPath.set(p, c.path)
      targets.byNoExt.set(noExt(p), c.path)
    }
    if (!evidenceOf.has(c.path)) evidenceOf.set(c.path, c.evidence)
  }

  const symbols = changedSymbols(root, changed, maxSymbols, ranges)
  const bySymbol = new Map(symbols.map(s => [s.name, { outside: [] as Dependent[], inside: [] as Dependent[], count: 0 }]))
  const byLower = new Map<string, string>()
  for (const s of symbols) if (!byLower.has(s.name.toLowerCase())) byLower.set(s.name.toLowerCase(), s.name)
  // One set of combined regexes per file extension: only the symbols that extension can use.
  const batchCache = new Map<string, Array<{ cs: RegExp; ci: RegExp }>>()
  const batchesFor = (fileExt: string) => {
    const cached = batchCache.get(fileExt)
    if (cached) return cached
    const names = symbols
      .filter(s => usableFrom(ext(s.path)).has(fileExt))
      .map(s => s.name)
      .sort((a, b) => b.length - a.length)
    const batches: Array<{ cs: RegExp; ci: RegExp }> = []
    for (let i = 0; i < names.length; i += BATCH) {
      const body = `(?<![\\w$])(?:${names.slice(i, i + BATCH).map(escape).join('|')})(?![\\w$])`
      batches.push({ cs: new RegExp(body, 'g'), ci: new RegExp(body, 'gi') })
    }
    batchCache.set(fileExt, batches)
    return batches
  }
  const definedAt = new Set(symbols.map(s => `${s.path}:${s.line}`))

  const importedBy = new Map<string, Dependent[]>()
  const areaHits = new Map<string, { keys: Set<string>; via: Map<string, number> }>()
  const hitArea = (dep: Dependent, via: string) => {
    if (ownFiles.has(dep.path)) return
    const a = areaHits.get(dep.area) ?? { keys: new Set<string>(), via: new Map<string, number>() }
    areaHits.set(dep.area, a)
    a.keys.add(`${dep.path}:${dep.line}`)
    a.via.set(via, (a.via.get(via) ?? 0) + 1)
  }

  const listing = listFiles(root, maxFiles)
  const crates = live.some(c => c.path.endsWith('.rs')) ? cratesFrom(root, listing.files) : []
  let truncated = listing.more
  let files = 0
  let bytes = 0
  for (const path of listing.files) {
    if (files >= maxFiles) {
      truncated = true
      break
    }
    const abs = root + sep + path.split('/').join(sep)
    let buf: Buffer
    try {
      const size = statSync(abs).size
      if (size > FILE_BYTES) continue
      if (bytes + size > maxBytes) {
        truncated = true
        break
      }
      buf = readFileSync(abs)
    } catch {
      continue
    }
    if (isBinary(buf)) continue
    files++
    bytes += buf.length
    const content = buf.toString('utf8')
    const lines = new Lines(content)
    const area = areaOf(path)
    const own = ranges.get(path)

    const fileExt = ext(path)
    const batches = batchesFor(fileExt)
    if (batches.length) {
      const vb = VB_EXT.has(fileExt)
      const seen = new Set<string>()
      for (const batch of batches) {
        const re = vb ? batch.ci : batch.cs
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(content))) {
          const name = vb ? byLower.get(m[0].toLowerCase()) : m[0]
          if (!name) continue
          const line = lines.lineOf(m.index)
          const key = `${name}\0${line}`
          if (seen.has(key)) continue
          seen.add(key)
          if (inRanges(own, line) || definedAt.has(`${path}:${line}`)) continue
          const raw = lines.text(line)
          const text = trimmed(raw)
          if (looksLikeComment(text, vb) || definesName(raw, name, fileExt, vb)) continue
          const bucket = bySymbol.get(name)!
          const dep = { path, line, area, text }
          bucket.count++
          const list = ownFiles.has(path) ? bucket.inside : bucket.outside
          if (list.length < maxUses) list.push(dep)
          hitArea(dep, name)
        }
      }
    }

    if (targets.byPath.size) {
      for (const hit of importTargets(content, lines, path, crates, targets)) {
        const list = importedBy.get(hit.file) ?? []
        if (list.some(d => d.path === path && d.line === hit.line)) continue
        const dep = { path, line: hit.line, area, text: trimmed(lines.text(hit.line)) }
        list.push(dep)
        importedBy.set(hit.file, list)
        hitArea(dep, hit.file.slice(hit.file.lastIndexOf('/') + 1))
      }
    }
  }

  return {
    symbols: symbols
      .map(({ score: _score, ...s }) => {
        const b = bySymbol.get(s.name)!
        return { ...s, usedBy: [...b.outside, ...b.inside].slice(0, maxUses), usedByCount: b.count }
      })
      .sort((a, b) => b.usedByCount - a.usedByCount || a.name.localeCompare(b.name)),
    importers: [...importedBy]
      .map(([file, deps]) => ({ file, evidence: evidenceOf.get(file) ?? '', importedBy: deps }))
      .sort((a, b) => b.importedBy.length - a.importedBy.length || a.file.localeCompare(b.file)),
    areas: [...areaHits]
      .map(([area, a]) => ({
        area,
        dependents: a.keys.size,
        via: [...a.via].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 5).map(([v]) => v),
      }))
      .sort((a, b) => b.dependents - a.dependents || a.area.localeCompare(b.area)),
    scanned: { files, bytes, truncated },
  }
}
