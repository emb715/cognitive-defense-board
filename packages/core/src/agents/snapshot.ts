import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { runCommand } from '../evidence/run.ts'
import type { CommandRunner } from '../evidence/types.ts'

/**
 * The code as it was at the end of a change, for agents to read. The person's checkout may be on
 * another commit (behind, ahead, mid-edit), so agents read a snapshot built straight from git
 * objects instead: the folders the change touched plus top-level files, text-sized files only.
 * Nothing in the repository is touched, and a snapshot is reused for the same commit.
 */

export const SNAPSHOT_LIMITS = { fileBytes: 512 * 1024, totalBytes: 150 * 1024 * 1024, files: 20_000 }

const ASSETS = /\.(png|jpe?g|gif|webp|bmp|ico|tga|psd|svgz|ogg|wav|mp3|flac|mp4|mov|webm|ttf|otf|woff2?|eot|zip|gz|tgz|bz2|xz|7z|rar|tar|jar|exe|dll|so|dylib|bin|pdb|o|a|class|pyc|blend|fbx|glb|gltf|obj|mtl|ktx2?|dds|import|pck|res|scn|mesh|anim|lock|frx|ctx|csm)$/i

export type Snapshot = { path: string; sha: string; files: number; bytes: number; skipped: number; dirs: string[] }

const id = (repo: string, sha: string) => `${createHash('sha256').update(repo).digest('hex').slice(0, 10)}-${sha.slice(0, 12)}`

type Entry = { oid: string; size: number; path: string }

/** Which blobs to write: under the dirs (and top-level files), small, not an asset, within the total cap. */
export function pickFiles(lsTree: string, dirs: string[]): { picked: Entry[]; skipped: number } {
  const picked: Entry[] = []
  let skipped = 0
  let total = 0
  const roots = new Set(dirs)
  for (const line of lsTree.split('\n')) {
    const m = /^\d+ blob ([0-9a-f]{40,64})\s+(\d+|-)\t(.+)$/.exec(line)
    if (!m) continue
    const [, oid, sizeText, path] = m
    const size = Number(sizeText)
    const top = path!.includes('/') ? path!.split('/')[0]! : null
    const wanted = top === null || roots.has(top)
    if (!wanted) continue
    if (!Number.isFinite(size) || size > SNAPSHOT_LIMITS.fileBytes || ASSETS.test(path!) || total + size > SNAPSHOT_LIMITS.totalBytes || picked.length >= SNAPSHOT_LIMITS.files) {
      skipped += 1
      continue
    }
    total += size
    picked.push({ oid: oid!, size, path: path! })
  }
  return { picked, skipped }
}

/** Stream blobs out of `git cat-file --batch` and write each to its path under `root`. */
async function writeBlobs(repo: string, root: string, entries: Entry[]): Promise<number> {
  if (entries.length === 0) return 0
  const child = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  const queue = [...entries]
  let buffer = Buffer.alloc(0)
  let current: { entry: Entry; size: number } | null = null
  let written = 0
  const safeRoot = normalize(root) + sep
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', code => (code === 0 || written === entries.length ? resolve() : reject(new Error(`git cat-file exited ${code}`))))
  })
  child.stdout.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      if (!current) {
        const nl = buffer.indexOf(10)
        if (nl < 0) return
        const header = buffer.subarray(0, nl).toString('utf8')
        buffer = buffer.subarray(nl + 1)
        const m = /^[0-9a-f]+ blob (\d+)$/.exec(header)
        const entry = queue.shift()
        if (!m || !entry) continue
        current = { entry, size: Number(m[1]) }
      }
      if (buffer.length < current.size + 1) return
      const body = buffer.subarray(0, current.size)
      buffer = buffer.subarray(current.size + 1)
      const target = normalize(join(root, current.entry.path))
      // Paths come from git, but never write outside the snapshot.
      // Binary content (a NUL byte early on) is not source an agent or the impact scan can read.
      if (target.startsWith(safeRoot) && !body.subarray(0, 8192).includes(0)) {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, body)
        written += 1
      }
      current = null
    }
  })
  child.stdin.end(entries.map(e => e.oid).join('\n') + '\n')
  await done
  return written
}

/** Every top-level folder at a commit: dependents of a change can live anywhere in the repo. */
export async function topFolders(repo: string, sha: string, run: CommandRunner = runCommand): Promise<string[]> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return []
  const tree = await run(['git', '-C', repo, 'ls-tree', '-d', '--name-only', '--end-of-options', sha], { timeoutMs: 30_000 })
  return tree.code === 0 ? tree.stdout.split('\n').map(l => l.trim()).filter(Boolean) : []
}

/** The snapshot for `sha`, built once. Returns null when the commit or repo can't be read. */
export async function snapshotAt(repo: string, sha: string, dirs: string[], home: string, run: CommandRunner = runCommand): Promise<Snapshot | null> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return null
  const path = join(home, 'snapshots', id(repo, sha))
  const marker = join(path, '.cdb-snapshot.json')
  const unique = [...new Set(dirs.filter(d => d && !d.startsWith('.') && !d.includes('/')))].sort()
  if (existsSync(marker)) {
    const { files, bytes, skipped, dirs: had } = JSON.parse(readFileSync(marker, 'utf8'))
    if (JSON.stringify(had) === JSON.stringify(unique)) {
      // Reused counts as recent, so pruning by age never takes a snapshot an agent is reading.
      touch(marker)
      return { path, sha, files, bytes, skipped, dirs: unique }
    }
  }
  const tree = await run(['git', '-C', repo, 'ls-tree', '-r', '-l', '--full-tree', '--end-of-options', sha], { timeoutMs: 60_000 })
  if (tree.code !== 0) return null
  const { picked, skipped } = pickFiles(tree.stdout, unique)
  rmSync(path, { recursive: true, force: true })
  mkdirSync(path, { recursive: true })
  const files = await writeBlobs(repo, path, picked)
  const bytes = picked.reduce((n, e) => n + e.size, 0)
  writeFileSync(marker, JSON.stringify({ repo, sha, files, bytes, skipped, dirs: unique }))
  try {
    pruneSnapshots(home, { keepPaths: [path] })
  } catch {
    // Cleaning up is best-effort; the snapshot just built is what matters.
  }
  return { path, sha, files, bytes, skipped, dirs: unique }
}

const MARKER = '.cdb-snapshot.json'
const DAY_MS = 24 * 60 * 60 * 1000

function touch(file: string): void {
  try {
    const now = new Date()
    utimesSync(file, now, now)
  } catch {
    // Only an age hint.
  }
}

/**
 * Remove snapshot folders under `<home>/snapshots` older than `maxAgeDays` or beyond the newest
 * `maxCount`, judged by their marker file. Only real folders with a marker are candidates (one
 * still being built has none yet); symlinks are never followed or removed, `keepPaths` are never
 * touched, and nothing outside `<home>/snapshots` is. Returns the folders removed.
 */
export function pruneSnapshots(home: string, keep: { maxAgeDays?: number; maxCount?: number; keepPaths?: string[] } = {}): string[] {
  const maxAgeMs = (keep.maxAgeDays ?? 30) * DAY_MS
  const maxCount = keep.maxCount ?? 20
  const root = resolve(home, 'snapshots')
  // A symlinked snapshots folder would lead outside home: leave it alone.
  const rootStat = lstatSync(root, { throwIfNoEntry: false })
  if (!rootStat?.isDirectory()) return []
  const kept = new Set((keep.keepPaths ?? []).map(p => resolve(p)))
  const snapshots: Array<{ path: string; at: number }> = []
  for (const name of readdirSync(root)) {
    const path = resolve(root, name)
    if (dirname(path) !== root) continue
    const dir = lstatSync(path, { throwIfNoEntry: false })
    const marker = lstatSync(join(path, MARKER), { throwIfNoEntry: false })
    if (!dir?.isDirectory() || !marker?.isFile()) continue
    snapshots.push({ path, at: marker.mtimeMs })
  }
  snapshots.sort((a, b) => b.at - a.at)
  const now = Date.now()
  const removed: string[] = []
  snapshots.forEach(({ path, at }, index) => {
    if (kept.has(path) || (index < maxCount && now - at <= maxAgeMs)) return
    rmSync(path, { recursive: true, force: true })
    removed.push(path)
  })
  return removed
}
