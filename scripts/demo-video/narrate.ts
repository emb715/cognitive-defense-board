/**
 * The full demo with cross-fades between scenes and a spoken voice-over.
 * The voice is Kokoro, a small open text-to-speech model run locally through uv (speak.py; needs
 * `brew install espeak-ng`; the model downloads on first use). DEMO_TTS=say uses macOS `say` instead.
 * Run edit.ts first: this reads the per-scene parts it leaves in DEMO_OUT/parts.
 * A scene shorter than its line of narration holds its last frame until the line ends.
 *
 *   DEMO_OUT=… node scripts/demo-video/narrate.ts                       # Kokoro, voice af_heart
 *   DEMO_VOICE=am_michael DEMO_SPEED=1 DEMO_OUT=… node scripts/demo-video/narrate.ts
 *   DEMO_TTS=say DEMO_VOICE=Samantha DEMO_OUT=… node scripts/demo-video/narrate.ts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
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
const NARRATION: Array<{ scene: string; transition?: string; cues: Array<[at: number, line: string]> }> = [
  { scene: 'title', cues: [[0, 'Cognitive Defense Board.']] },
  {
    scene: 'explain',
    transition: 'fadeblack',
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
      [0, 'Then, test yourself. The board’s answers hide. Answer as you would at a whiteboard: you’re graded on reasons, not recall.'],
      [8.6, 'A vague answer gets a sharper follow-up.'],
      [24.2, 'Each grade says what you covered, and what you missed.']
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
  { scene: 'end', transition: 'fadeblack', cues: [[0, 'Try it on the demo board.']] }
]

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

const scenes = NARRATION.map(({ scene: name, transition = 'fade', cues }) => {
  const video = join(parts, `${name}.mp4`)
  if (!existsSync(video)) throw new Error(`missing ${video}: run edit.ts first`)
  const lines = cues.map(([at], i) => {
    const audio = join(voice, `${name}-${i}.${ext}`)
    return { at, audio, spoken: seconds(audio) }
  })
  return { name, video, transition, lines, length: seconds(video) }
})

// A line starts with its caption, or after the line before it ends; the scene holds its last frame
// until its last line is done, then the next fade starts.
let start = 0
const timeline = scenes.map((s, i) => {
  const fadeIn = i === 0 ? 0 : FADE
  const fadeOut = i === scenes.length - 1 ? 0 : FADE
  let free = fadeIn + LEAD
  const lines = s.lines.map(l => {
    const from = Math.max(l.at + (l.at ? 0.2 : fadeIn + LEAD), free)
    free = from + l.spoken + 0.35
    return { ...l, from: start + from }
  })
  const needed = free - 0.35 + TAIL + fadeOut
  const length = Math.max(s.length, needed)
  const at = { ...s, lines, start, hold: length - s.length, length, spoken: s.lines.reduce((n, l) => n + l.spoken, 0) }
  start += length - fadeOut
  return at
})
const total = start
const clips = timeline.flatMap(s => s.lines)

const inputs = timeline.flatMap(s => ['-i', s.video])
const voices = clips.flatMap(l => ['-i', l.audio])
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
  filters.push(`[${last}][v${k + 1}]xfade=transition=${s.transition}:duration=${FADE}:offset=${offset.toFixed(3)}[${label}]`)
  last = label
})
filters.push(`[${last}]fade=t=out:st=${(total - 0.8).toFixed(3)}:d=0.8[video]`)
clips.forEach((l, i) => {
  const ms = Math.round(l.from * 1000)
  filters.push(`[${timeline.length + i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[a${i}]`)
})
filters.push(
  `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:duration=longest,` +
    `apad,atrim=0:${total.toFixed(3)},loudnorm=I=-16:TP=-1.5:LRA=11[audio]`
)

const out = join(OUT, 'demo-full-voice.mp4')
ff([
  ...inputs,
  ...voices,
  '-filter_complex', filters.join(';'),
  '-map', '[video]', '-map', '[audio]',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30',
  '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
  out
])
for (const s of timeline) {
  console.log(`${s.name.padEnd(12)} at ${s.start.toFixed(1).padStart(6)}s  scene ${s.length.toFixed(1)}s  voice ${s.spoken.toFixed(1)}s${s.hold > 0 ? `  held +${s.hold.toFixed(1)}s` : ''}`)
}
console.log(`demo-full-voice.mp4  ${Math.floor(seconds(out) / 60)}:${String(Math.round(seconds(out) % 60)).padStart(2, '0')}`)
