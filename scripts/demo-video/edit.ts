/**
 * Cuts the recorded scenes (record.ts) into the full demo video and the short clips, with ffmpeg.
 * Each scene keeps only its kept segments; scenes are joined with no transitions.
 *
 *   DEMO_OUT=… node scripts/demo-video/edit.ts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = resolve(process.env.DEMO_OUT ?? 'demo-video-out')
type SceneRecord = { name: string; file: string; segments: Array<[number, number]> }

// Every manifest in the folder: a later partial re-take (manifest-<names>.json) replaces those scenes.
const scenes = new Map<string, SceneRecord>()
for (const file of readdirSync(OUT).filter(f => /^manifest.*\.json$/.test(f)).sort((a, b) => a.length - b.length || a.localeCompare(b))) {
  for (const scene of JSON.parse(readFileSync(join(OUT, file), 'utf8')) as SceneRecord[]) scenes.set(scene.name, scene)
}

const FULL = ['title', 'explain', 'summary', 'tour', 'diagrams', 'test', 'brief', 'comment', 'suggestions', 'plan', 'terminal', 'end']
const CLIPS: Record<string, string[]> = {
  'clip-1-explain-a-change': ['card-explain', 'explain', 'end'],
  'clip-2-read-a-big-board': ['card-board', 'summary', 'tour', 'diagrams', 'end'],
  'clip-3-test-yourself': ['card-test', 'test', 'brief', 'end'],
  'clip-4-comment-and-ask-claude': ['card-comment', 'comment', 'suggestions', 'end'],
  'clip-5-plan-boards': ['card-plan', 'plan', 'terminal', 'end']
}

const parts = join(OUT, 'parts')
mkdirSync(parts, { recursive: true })
const ff = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
const ENCODE = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-an']

/** One mp4 per scene: its kept segments, in order. */
function scenePart(name: string): string | null {
  const scene = scenes.get(name)
  if (!scene || !existsSync(scene.file)) {
    console.warn(`missing scene: ${name}`)
    return null
  }
  const out = join(parts, `${name}.mp4`)
  const segments = scene.segments.length ? scene.segments : [[0, 1e9] as [number, number]]
  const pieces = segments.map(([from, to], i) => {
    const piece = join(parts, `${name}-${i}.mp4`)
    ff(['-ss', (from / 1000).toFixed(3), '-to', (to / 1000).toFixed(3), '-i', scene.file, ...ENCODE, piece])
    return piece
  })
  join_(pieces, out)
  return out
}

function join_(files: string[], out: string) {
  const list = join(parts, `${out.split('/').pop()}.txt`)
  writeFileSync(list, files.map(f => `file '${f}'`).join('\n'))
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out])
}

const built = new Map<string, string | null>()
const part = (name: string) => {
  if (!built.has(name)) built.set(name, scenePart(name))
  return built.get(name)
}

const final = (name: string, names: string[]) => {
  const files = names.map(part).filter((f): f is string => Boolean(f))
  const out = join(OUT, `${name}.mp4`)
  join_(files, out)
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString())
  console.log(`${name}.mp4  ${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`)
}

final('demo-full', FULL)
for (const [name, names] of Object.entries(CLIPS)) final(name, names)
