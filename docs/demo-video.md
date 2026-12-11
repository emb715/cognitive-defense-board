# Demo video: script and user flow (draft)

**Goal.** In about 4 minutes, show a developer how to take a finished change, understand it on a
board, test themselves on it, and discuss it with Claude, all with the code closed.

**Audience.** Developers who use Claude Code and get asked "why did you do it this way?" in review,
in a demo or in a hand-over.

**Data.** Everything runs on the demo board (a made-up refunds feature), so the video shows no real
project. The one model call on screen (the `@claude` reply) is real; the slow one (explaining a
change) is cut to its start and its end.

**Format.** 1440×900 browser window, dark theme, captions only (no voice-over): each scene has one
short caption shown at the bottom while it plays. Cursor highlighted, clicks shown.

---

## The user flow at a glance

```
Home ─► New → Explain a change ─► Collect and explain ─► Board
                                                     │
          ┌──────────────────────────────────────────┤
          ▼                    ▼                    ▼                     ▼
   Summary + Tour      Diagrams + evidence    Test yourself ─► Brief   Comment / pin ─► @claude ─► Suggestions
```

---

## Scenes

| # | Time | On screen | Caption |
|---|------|-----------|---------|
| 1 | 0:00–0:12 | Title card over a blurred board | **Cognitive Defense Board.** Explain and defend a change with the code closed. |
| 2 | 0:12–0:30 | Home screen → **New** menu opens → **Explain a change**. Paste a PR link; recent repos show under the field. | Paste a PR link, a branch or a commit range. |
| 3 | 0:30–0:42 | Click **Collect and explain**. Progress steps tick (commits, diff, PR discussion, sessions). Cut. | One model call turns the evidence into a board. Every card cites its source. |
| 4 | 0:42–1:05 | The finished board fits the screen, then the **Summary** tab: the change in short, its size, a list of sections. Click a section: the view flies there. | Start with the Summary. |
| 5 | 1:05–1:25 | Press **Tour**. Next → next through *How it works*, *Sequences*, *Decisions*. The Next button stays in place. | Tour walks the board in order. |
| 6 | 1:25–1:50 | Hover a citation: the code line pops up. Open **Where it changed** (heat map), **How the options compare**, **Risk matrix**, **Data model**. Filter to one area; dim the rest. | Diagrams drawn from the change itself. Hover any source to see it. |
| 7 | 1:50–2:25 | **Test yourself**. Answers on the board hide. A question: "Why 409 and not 422?" Type a short answer → graded *shaky*, a sharper follow-up appears. Answer it → *defended*. Esc. | Test yourself. Graded on reasons, not recall. |
| 8 | 2:25–2:45 | Readiness tab: the score, areas marked defended / shaky / can't explain, also on the board. **Open the brief**: what you said, what you missed, the evidence to re-read. | See what to re-read. |
| 9 | 2:45–3:25 | Press **C** (Comment tool). Click beside the *Before and after* cards: a pin drops, a composer opens. Type "@claude which cards are closest, and what's missing from them?" → Comments tab: Claude's reply arrives (sped up), with bold and lists. | Drop a comment anywhere. Ask @claude. |
| 10 | 3:25–3:45 | Suggestions tab: Claude's suggested changes, each with a reason. **Accept** one; it appears on the board. **Take back**. | Claude suggests; you decide. |
| 11 | 3:45–4:00 | **New → Board from a plan** briefly: a plan becomes a route; **Run the route** shown. Then Claude Code in a terminal: "Open the refunds board and tell me my weak areas." | Plan boards, and the same board from Claude Code or Claude Desktop. |
| 12 | 4:00–4:10 | End card: `npm run kitchensink`, or **New → Load the demo board**. | Try it on the demo board. |

---

## Short clips

Five clips of about 30 seconds each, cut from the same recording as the full video (same scenes,
tighter timings), so one recording session makes all six. Each opens on a one-line title card and
ends on the end card (scene 12).

| Clip | From scenes | Title card | Shows |
|------|-------------|------------|-------|
| Explain a change | 2–4 | Turn a PR into a board | New → Explain a change, Collect and explain (cut), the finished board and its Summary |
| Read a big board | 4–6 | Find your way around | Summary links, Tour, hover a source, one diagram, a filter |
| Test yourself | 7–8 | Can you explain it with the code closed? | A question, a graded answer, the follow-up, readiness and the brief |
| Comment and ask Claude | 9–10 | Ask about any spot on the board | Drop a pin, `@claude`, the reply, accept a suggestion |
| Plan boards | 11 | From a plan to a route | Board from a plan, the route, Run the route |

## What needs setting up before recording

- A clean data folder (`CDB_HOME=…`) so only the demo board shows; Load the demo board from the home
  screen.
- For scene 3, a real change to explain: the demo repository (`~/.cognitive-defense/demo/refunds`)
  has real git history, so **Explain a change** can run on a range in it. Cut while it runs.
- For scenes 7–8, a drill takes real model calls (grading). Run it once before recording, or
  record it as it happens and speed up the waits.
- For scene 9, one real `@claude` call (about a minute); speed it up.
- For scene 11, the plan board, and a real Claude Code session asking the board MCP about the
  refunds board. A browser script can't drive a terminal, so this part is recorded separately (a
  terminal recording) and joined in the edit.

## Recording it

The scenes are scripted with Playwright ([scripts/demo-video/record.ts](../scripts/demo-video/record.ts)) and cut with
ffmpeg ([edit.ts](../scripts/demo-video/edit.ts)), so a re-take after a UI change is a few commands. It runs on its own
data folder, never yours, and makes real model calls (explaining the change, laying out the plan, grading
answers, the `@claude` reply).

```bash
export DEMO_HOME=/tmp/cdb-demo DEMO_OUT=/tmp/cdb-demo-video
CDB_HOME=$DEMO_HOME CDB_REPO_HOME=$DEMO_HOME node packages/core/src/cli.ts serve --port 4340 &
node scripts/demo-video/record.ts            # every browser scene; --only comment,plan re-takes some
DEMO_TERMINAL=terminal.json node scripts/demo-video/record.ts --only terminal
node scripts/demo-video/edit.ts              # demo-full.mp4 and the five clips in $DEMO_OUT
```

`CDB_REPO_HOME` keeps the repository picker to the demo's own folder. The Claude Code scene replays a real
`claude -p` run's prompt, MCP tool calls and answer (`terminal.json`: `{ prompt, tools, answer }`), from
Claude Code pointed at the same data folder.

For a voiced cut, with cross-fades between scenes and a line spoken with each caption:

```bash
brew install espeak-ng                       # once; Kokoro's model downloads on first run
node scripts/demo-video/narrate.ts           # demo-full-voice.mp4 and the clips (-voice) in $DEMO_OUT
```

The voice is [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), an open text-to-speech model run locally
through `uv` ([speak.py](../scripts/demo-video/speak.py)); nothing is sent anywhere. `DEMO_VOICE` picks another
of its voices (`am_michael`, `bf_emma`, …), `DEMO_SPEED` the pace. The lines and their timings are in
`NARRATION` in narrate.ts.

## On the docs site

The videos and these docs are published together by the docs site ([site/](../site/content.json)):

```bash
npm run site                                 # builds site/dist and serves it on http://localhost:4350
npm run site:deploy                          # builds it and publishes it to https://cognitive-defense-board.vercel.app
```

The site goes up already built (`site/vercel.json`, `site/.vercelignore`), with the videos from `demo-video/`
in it, so publish from a checkout that has them. The first deploy on a new computer asks to link the
Vercel project: `cd site && vercel link --project cognitive-defense-board`.

To add a video, record and cut it, upload it to the demo release
(`gh release upload demo <file> --clobber`), and add an entry to `videos` in `site/content.json`: `id`,
`title`, `summary`, `file`, the second to take the `poster` frame from, a `tag`, and the `doc` section it
belongs to. A new doc is an entry in `docs`. The build copies videos from `demo-video/` when they are there
(with a poster frame and their length) and plays them from the release otherwise.
