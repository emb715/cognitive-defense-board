/**
 * The full demo and the short clips, with cross-fades between scenes and a spoken voice-over.
 * The voice is Kokoro, a small open text-to-speech model run locally through uv (speak.py; needs
 * `brew install espeak-ng`; the model downloads on first use). DEMO_TTS=say uses macOS `say` instead.
 * Run edit.ts first: this reads the per-scene parts it leaves in DEMO_OUT/parts.
 * A scene shorter than its line of narration holds its last frame until the line ends.
 *
 *   DEMO_OUT=… node scripts/demo-video/narrate.ts                       # Kokoro, voice af_heart; --only clip-3 for one
 *   DEMO_VOICE=am_michael DEMO_SPEED=1 DEMO_OUT=… node scripts/demo-video/narrate.ts
 *   DEMO_TTS=say DEMO_VOICE=Samantha DEMO_OUT=… node scripts/demo-video/narrate.ts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = resolve(process.env.DEMO_OUT ?? 'demo-video-out')
const TTS = process.env.DEMO_TTS ?? 'kokoro'
const VOICE = process.env.DEMO_VOICE ?? (TTS === 'say' ? 'Samantha' : 'af_heart')
const SPEED = Number(process.env.DEMO_SPEED ?? '1.08')
const FADE = 0.6 // seconds each cross-fade overlaps two scenes
const LEAD = 0.35 // silence after a fade before the line starts
const TAIL = 0.7 // silence after a line before the next fade starts

/** Each scene's lines, timed (seconds into the scene) to land with the caption they speak. */
const NARRATION: Array<{ scene: string; cues: Array<[at: number, line: string]> }> = [
  { scene: 'title', cues: [[0, 'Cognitive Defense Board.']] },
  {
    scene: 'explain',
    cues: [
      [0, 'You merged it. Can you explain it, without opening the code?'],
      [3.8, 'Paste a pull request link, a branch, or a commit range.'],
      [9.2, 'One model call turns the commits, the diff, and the discussion into a board. Every card cites its source.'],
      [15.6, 'The board explains what the change does, how, why, and what could go wrong.']
    ]
  },
  { scene: 'summary', cues: [[0, 'Start with the Summary: the change in short, with a link to every section.']] },
  { scene: 'tour', cues: [[0, 'Press Tour to walk the board in order, one section at a time.']] },
  {
    scene: 'diagrams',
    cues: [
      [0, 'The diagrams are drawn from the change itself.'],
      [11.9, 'Hover any source to see the code, commit, or comment behind it.'],
      [15.3, 'Filter to one area, and the rest dims.']
    ]
  },
  {
    scene: 'test',
    cues: [
      [0, 'Test yourself, and the board’s answers hide. Answer as you would at a whiteboard: you’re graded on reasons, not recall.'],
      [8.6, 'A vague answer gets a sharper follow-up.'],
      [22.2, 'Each grade says what you covered, and what you missed.']
    ]
  },
  {
    scene: 'brief',
    cues: [
      [0, 'Readiness shows where you’re solid, on the board and in the brief.'],
      [6.6, 'The brief: what you said, what you missed, and the evidence to re-read.']
    ]
  },
  {
    scene: 'comment',
    cues: [
      [0, 'Drop a comment anywhere: press C, and click a spot.'],
      [5.9, 'Mention Claude, and it reads the cards around the pin, and the code.'],
      [10.4, 'Claude answers in the thread.']
    ]
  },
  {
    scene: 'suggestions',
    cues: [
      [0, 'Claude never edits the board. It suggests, and you accept or skip each change.'],
      [6.1, 'Changed your mind? Take it back.']
    ]
  },
  {
    scene: 'plan',
    cues: [
      [0, 'Plans too: describe one, and Claude lays it out as a route.'],
      [9.2, 'Run the route, and agents work each stop in order, then write a brief.']
    ]
  },
  { scene: 'terminal', cues: [[0, 'And it’s the same board from Claude Code, or Claude Desktop, through MCP. Ask for your weak spots, and Claude reads the board to answer.']] },
  { scene: 'end', cues: [[0, 'Try it on the demo board.']] },
  // Title cards that open the short clips.
  { scene: 'card-explain', cues: [[0, 'Explain a change: turn a pull request into a board.']] },
  { scene: 'card-board', cues: [[0, 'Read a big board, and find your way around it.']] },
  { scene: 'card-test', cues: [[0, 'Test yourself. Can you explain it, with the code closed?']] },
  { scene: 'card-comment', cues: [[0, 'Comment, and ask Claude about any spot on the board.']] },
  { scene: 'card-plan', cues: [[0, 'Plan boards: from a plan, to a route.']] }
]

/** The same cuts as edit.ts, each with fades and the voice. */
const FULL = ['title', 'explain', 'summary', 'tour', 'diagrams', 'test', 'brief', 'comment', 'suggestions', 'plan', 'terminal', 'end']
const CLIPS: Record<string, string[]> = {
  'clip-1-explain-a-change': ['card-explain', 'explain', 'end'],
  'clip-2-read-a-big-board': ['card-board', 'summary', 'tour', 'diagrams', 'end'],
  'clip-3-test-yourself': ['card-test', 'test', 'brief', 'end'],
  'clip-4-comment-and-ask-claude': ['card-comment', 'comment', 'suggestions', 'end'],
  'clip-5-plan-boards': ['card-plan', 'plan', 'terminal', 'end']
}
/** Fades through black out of a title card and into the end card; cross-fades between the rest. */
const transition = (before: string, scene: string) => (before === 'title' || before.startsWith('card-') || scene === 'end' ? 'fadeblack' : 'fade')

const parts = join(OUT, 'parts')
const voice = join(OUT, 'voice')
mkdirSync(voice, { recursive: true })
const ff = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
const seconds = (file: string) =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString())

/** Speaks every line to a file, all at once (the model loads once). */
function speak(lines: Array<{ text: string; out: string }>) {
  if (TTS === 'say') {
    for (const l of lines) execFileSync('say', ['-v', VOICE, '-r', String(Math.round(178 * SPEED)), '-o', l.out, l.text])
    return
  }
  const script = join(dirname(fileURLToPath(import.meta.url)), 'speak.py')
  execFileSync('uv', ['run', '--quiet', '--python', '3.12', '--with', 'kokoro', '--with', 'soundfile', 'python', '-I', script], {
    input: JSON.stringify({ voice: VOICE, speed: SPEED, lines }),
    stdio: ['pipe', 'ignore', 'ignore']
  })
}

const ext = TTS === 'say' ? 'aiff' : 'wav'
const wanted = NARRATION.flatMap(({ scene, cues }) => cues.map(([, text], i) => ({ text, out: join(voice, `${scene}-${i}.${ext}`) })))
speak(wanted)

const cues = new Map(NARRATION.map(n => [n.scene, n.cues]))
const recorded = new Map<string, number>()
for (const { scene } of NARRATION) {
  const video = join(parts, `${scene}.mp4`)
  if (!existsSync(video)) throw new Error(`missing ${video}: run edit.ts first`)
  recorded.set(scene, seconds(video))
}
const spoken = new Map(wanted.map(w => [w.out, seconds(w.out)]))

function build(name: string, names: string[]) {
  // A line starts with its caption, or after the line before it ends; the scene holds its last frame
  // until its last line is done, then the next fade starts.
  let start = 0
  const timeline = names.map((scene, i) => {
    const fadeIn = i === 0 ? 0 : FADE
    const fadeOut = i === names.length - 1 ? 0 : FADE
    let free = fadeIn + LEAD
    const lines = cues.get(scene)!.map(([at], k) => {
      const audio = join(voice, `${scene}-${k}.${ext}`)
      const from = Math.max(at + (at ? 0.2 : fadeIn + LEAD), free)
      free = from + spoken.get(audio)! + 0.35
      return { audio, from: start + from }
    })
    const kept = recorded.get(scene)!
    const total = Math.max(kept, free - 0.35 + TAIL + fadeOut)
    const at = { scene, video: join(parts, `${scene}.mp4`), lines, start, hold: total - kept, length: total }
    start += total - fadeOut
    return at
  })
  const total = start
  const lines = timeline.flatMap(s => s.lines)

  const filters: string[] = []
  timeline.forEach((s, i) => {
    const hold = s.hold > 0 ? `,tpad=stop_mode=clone:stop_duration=${s.hold.toFixed(3)}` : ''
    filters.push(`[${i}:v]fps=30,format=yuv420p,settb=AVTB${hold}[v${i}]`)
  })
  let last = 'v0'
  let offset = 0
  timeline.slice(1).forEach((s, k) => {
    offset += timeline[k].length - FADE
    const label = `x${k + 1}`
    filters.push(`[${last}][v${k + 1}]xfade=transition=${transition(timeline[k].scene, s.scene)}:duration=${FADE}:offset=${offset.toFixed(3)}[${label}]`)
    last = label
  })
  filters.push(`[${last}]fade=t=out:st=${(total - 0.8).toFixed(3)}:d=0.8[video]`)
  lines.forEach((l, i) => {
    const ms = Math.round(l.from * 1000)
    filters.push(`[${timeline.length + i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[a${i}]`)
  })
  filters.push(
    `${lines.map((_, i) => `[a${i}]`).join('')}amix=inputs=${lines.length}:normalize=0:duration=longest,` +
      `apad,atrim=0:${total.toFixed(3)},loudnorm=I=-16:TP=-1.5:LRA=11[audio]`
  )

  const out = join(OUT, `${name}.mp4`)
  ff([
    ...timeline.flatMap(s => ['-i', s.video]),
    ...lines.flatMap(l => ['-i', l.audio]),
    '-filter_complex', filters.join(';'),
    '-map', '[video]', '-map', '[audio]',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
    out
  ])
  // Where each scene starts, for players that jump to a chapter (the docs site's scroll story).
  writeFileSync(join(OUT, `${name}.chapters.json`), JSON.stringify(timeline.map(s => ({ scene: s.scene, start: Number(s.start.toFixed(2)) }))))
  const held = timeline.filter(s => s.hold > 0.05).map(s => `${s.scene} +${s.hold.toFixed(1)}s`)
  const made = seconds(out)
  console.log(`${name}.mp4  ${Math.floor(made / 60)}:${String(Math.round(made % 60)).padStart(2, '0')}${held.length ? `  (held: ${held.join(', ')})` : ''}`)
}

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null
for (const [name, names] of [['demo-full-voice', FULL] as const, ...Object.entries(CLIPS).map(([n, s]) => [`${n}-voice`, s] as const)]) {
  if (!only || only.some(o => name.startsWith(o))) build(name, [...names])
}
