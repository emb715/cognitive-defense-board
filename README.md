# Cognitive Defense Board

Whoever ships a change should be able to explain it at a whiteboard and defend its decisions with
the code closed. This is a local-first whiteboard that Claude can read and write. It plans work,
explains finished work with evidence for every claim, and drills you on it until you can defend it.

Inspired by [hermes-whiteboard](https://github.com/Adolanium/hermes-whiteboard) (MIT). Architecture:
[docs/m0-architecture.md](docs/m0-architecture.md).

## Status

| Milestone | State |
|---|---|
| M0 research and architecture | done |
| M1 board, canvas, plan-to-board | done |
| M2 evidence adapters (sessions, transcripts, git, GitHub, plan) and timeline | done |
| M3 "What happened" board with provenance | done |
| M4 Defense mode | done |
| M5 run the route, hand to Claude, ask, grouping; export to Markdown, CSV and HTML | done |

## Run it

Needs Node 23.6 or newer (built-in `node:sqlite` and TypeScript type stripping), `git`, and for
GitHub evidence the `gh` CLI signed in. Model calls and agents use your Claude Code sign-in.

```bash
npm install
```

```bash
npm run build
```

```bash
npm run serve
```

Open http://127.0.0.1:4319. In the Claude desktop app's Code tab, the `board` entry in
`.claude/launch.json` opens it in the browser pane beside the chat.

Everything lives in `~/.cognitive-defense/` (override with `CDB_HOME`): `boards.db` and the code
snapshots agents read.


**See every component at once:** `npm run kitchensink` builds a "Kitchen sink" board from a small demo
repository (a refunds feature with real git history) and hand-written findings: every diagram, card
kind, the whiteboard basics, a comment thread and a waiting suggestion. No model call; running it
again replaces it. It prints the board's link.

## Explain finished work: "What happened"

1. **Changes → Explain a piece of work.** Name it and say what it covers, in any mix: a repository,
   a commit range, a branch, PR numbers, a date range, Claude Code sessions on this computer, pasted
   or exported transcripts (Claude.ai export JSON, JSON messages, JSONL, or `User:` / `Claude:` text),
   and the plan board it started from.
2. **Collect evidence.** Reads everything locally and read-only:
   - **Claude Code sessions** from `~/.claude/projects` (worktrees and subagents included): prompts,
     answers, which files were edited, which commits were made.
   - **git**: commits, per-file hunks with line ranges, blame on the lines each commit replaced,
     branches and tags. A PR-only scope still gets its commits.
   - **GitHub via `gh`**: PR bodies (with links to the Claude threads behind them), review threads with
     file:line, reviews, CI checks, closing issues.
   - **The plan board**: its sections, notes, action items and delivered results.

   Secrets and tokens are stripped before anything is stored: known key formats, private keys, JWTs,
   credentials in URLs, `KEY=value` secrets, and long random strings next to words like "token".
   The timeline shows every record, by day and source, each with its citation.
3. **Explain what happened.** First the board scans a snapshot of the code at the change's last
   commit for **code outside the change that depends on it**. Then one model call reads an evidence
   pack where every item has a handle. A change too long for one call is read in up to 6 time
   slices (3 calls at once), each writing notes that cite the same handles, and one more call
   merges the notes; a change bigger than that leaves its lowest-value records out and says how
   many. The board follows the whiteboard test:

   | Question | On the board |
   |---|---|
   | How does it work? | **How it works**: the parts and the data flow, drawn as one diagram (cards and labelled arrows) |
   | Why X and not Y? | **Decisions**: what was decided, the options that lost, why it won, the trade-offs, and whose reason it was. "Red flag: the agent picked it" when only the AI gave one |
   | What if this actor is hostile? | **Trust boundaries**: who, what they can reach, the check that stops them and where, any gap |
   | What data structure, and why? | **Data structures**: shape, how it is read and written, what it costs as load grows, why; led by a **data model** when the evidence shows fields or relations |
   | Where does it fail? | **Failure modes** (what the user sees, the signal that tells you) beside **invariants** (what breaks if they stop holding) |

   Also:
   - **Diagrams on the board**: the "How it works" card draws the parts and their numbered flows,
     and each sequence card draws its walk-through as lifelines; a step linked to code opens that
     line when clicked. Both are drawn from the board's own cards and arrows (same drawing as the
     brief), so editing a part or an arrow redraws them, and both are hidden while testing.
   - **A heat map** leads the change map: one tile per area, sized by lines changed and coloured by
     how you defended it (green, amber, red; grey until asked). A tile takes you to its area card.
   - **A dependency graph** leads System impact: outside areas that depend on the change on the
     left, the changed areas they reach into on the right, lines as thick as the uses found
     (dashed boxes were found by name only). Each box takes you to its card.
   - **A timeline strip** leads the timeline: one column per day (per week on long changes), one
     lane each for sessions, commits, PRs, review comments and failed checks, dots sized by count.
     A column takes you to that day's card.
   - **Before and after** cards, after the change map: the four most-changed source files as real
     diffs side by side (old on the left, new on the right), each citing its file change. Same files
     as the brief's section; a long diff scrolls inside its card and says when it was cut.
   - **Sequences**: 1–3 key scenarios walked step by step, each step at the line of code that does
     it. The model names the file and function; the board finds the line in the code at the
     change's last commit, so a step can't cite code that isn't there. It reads loose names
     (`AdminCommand::GlobalQuestDate { now }`), legacy names ported to snake_case and message ids,
     but never plain prose; failing that, the step's own label, inside the file it named. Steps it
     can't find say so.
   - **Lifecycles**: 0–2 state diagrams for things the change moves through named states (a quest:
     inactive → active → locked → finished). Rounded states, a dot into the first one, final states
     double-bordered, each transition labelled with its trigger and guard; the card's text lists the
     transitions, and each one is found in the code like a sequence step. The brief draws them under
     "How does it work?", and the drill asks you to walk each one.
   - **A data model** leads Data structures when a structure lists its fields (with key, unique or
     nullable) or relations to another structure (with cardinality, e.g. 1–n): one box per structure
     with its fields, relation lines with a count at each end. A box takes you to its card; the
     brief shows the same picture under "What data structure, and why?".
   - **A decision log**: what was asked for (by you, a reviewer or the plan), which decisions serve
     each request, and which ones the agent made on its own initiative.
   - a summary, the **change map** (areas by churn; "uses (N imports)" arrows where one changed area
   imports another, cited at the import line, and "changed together" where they only share commits), **system
   impact** (the scanned dependents, cited at file:line, then what they mean), risks and loose ends,
   **plan vs. actual**, and a **timeline**. **Explain again** rebuilds the same board in one undo step,
   keeping your own notes and drills.

4. **Explain each PR** (on a change with two or more PRs): one board per PR, in dependency order
   (a PR built on another comes after it), under an overview board that joins them with "builds
   on" arrows. One model call per PR.

   **Every card cites its evidence**: a commit and file:line (linked to GitHub at that commit), a PR
   or review comment URL, a session id and time, or a plan item. A card with none is labelled
   **inferred**. Handles a model invents are dropped, so an unsupported claim never looks supported.
   Arrows that claim a connection cite theirs too: a "uses" arrow its import lines, a "changed
   together" arrow the commits both areas share, a flow in "How it works" what the model rested it
   on. On the canvas the label says how many sources back it; select the arrow to open them.

## Summary, readiness and test mode

A "What happened" board opens on the **Summary** tab: the change in short, its scope, its size in
figures (areas, files, lines, commits, decisions, walk-throughs, risks), **Open the brief**, and the
board's sections, each a click away.

**Readiness** is a switch at the bottom of the Summary tab, per change and off by default. Off, the
board and the brief only explain: no score, no defended / shaky / can't-explain marks, no study cards,
no answers of yours. On (or as soon as you take a test), a **Readiness** tab shows where you stand at
a glance (readiness, the five questions, the top things to re-read) with **Test yourself** and **Open
the brief**; question count, areas, the brief download and past tests sit under **More**. Turning it
off hides all of it again without deleting anything.

**Test yourself** (in the panel or the top bar) turns test mode on: the board's answers are hidden
and Claude plays a tough reviewer, asking the five questions first, then data flows, why a file is
touched, and what is still risky. **Stop testing**, the same button, or Esc leaves at any point.
Nothing resumes by itself: a test you left offers **Continue** or **New test** the next time you
turn test mode on.

The bar is **reasons, not recall**: the grader never asks for function names, paths or config
values. It is told what a confident answer names for each question, and the red flag to catch:
reading the code aloud, "the agent picked it", "we validate input" (where?), not being able to
name the structure, "it has tests". Any red flag caps the answer at shaky.

While testing, closed-book mode blurs the board. Each answer is graded against the evidence in
one model call, and "I don't know" needs none. A grade says:
- what you covered and what you missed
- what the evidence contradicts
- any red flag
- exactly what to re-read

When an answer is shaky, the reviewer asks one sharper follow-up.

Each graded answer counts at once: it marks the areas on the board **defended**, **shaky** or
**can't explain**, and adds
**study cards** for weak areas, each pointing to the commits, lines and comments to re-read. Each
change keeps a **readiness score**: the whiteboard test, the average over the five questions the
board can ask, unasked ones counting as zero. The last answer ends the test by itself. Past tests
are saved and can be deleted.

**The defense brief** (Panel → Readiness → Open the brief, or download it as HTML or Markdown) is one
visual page to read before a review, and it holds the answers:
- a readiness ring and a scorecard for the five questions
- per question, the board's answer, drawn out:
  - how it works as a diagram of parts and numbered flows
  - decisions as cards (chose / over / because / cost) with who said what behind them
  - trust boundaries, data structures and failure modes as tables, gaps in red
- your latest answer under each, with its grade, what it missed and any red flag
- system impact and churn as bar charts, risks, the timeline
- **before and after** for the most-changed files (modified source first; never tests, lockfiles or
  assets): the real diff side by side, old code on the left and new on the right, cited to its commit.
  No model writes it. In Markdown it is a `diff` block.
- a re-read list that ticks off what you have opened

It runs no scripts and cites everything. Opening it leaves test mode, since it shows the answers.
The panel's re-read list counts what you have studied.

## Agents

- **Hand to Claude**: select a note or action item and press the button. An agent does it and
  delivers the result as a card next to it.
- **Ask about this**: select items, or drag over an area with `L`, and ask. The answer lands beside
  them.
- **Suggest groups**: groups and next steps, each with a reason, waiting under Suggestions for you to
  accept or skip.
- **Run the route**: agents travel the board stop by stop, taking each stop's open action items.
  What one stop delivers is handed to the next, and a final brief sums up everything.

Limits: 4 minutes and 24 tool calls per agent, and at most 3 at once. Every run has a Stop.

Agents only read. They have Read, Grep, Glob and web search, and nothing that writes, runs commands
or sends messages.

On a board that explains a change, they read a **snapshot of the code at the change's last commit**.
It's built from git objects because your checkout may be on another commit. The snapshot holds the
repository's source only: assets, binaries and files over 512 KB are left out, and your repository
is never touched. Old snapshots are pruned.

A hook checks every tool call. File reads can't leave the snapshot, because board text is untrusted
and must not steer an agent to `~/.ssh`. Past its call limit, an agent is told to answer with what it
has rather than losing its work.

Agent sessions are never saved, so they never show up among the transcripts the board reads.

## Comments

Leave a comment on any note, card, text, section or arrow, or on the whole board. A badge on the item
shows how many comments its open threads hold; a selected item shows **+** to start one. The badge
opens the **Comments** tab beside Suggestions, which lists open threads (all of them, or one item's).
Write, reply and resolve there; resolved threads leave the list and their badges.

Mention **`@claude`** in a comment or reply to ask an agent. Only that mention calls a model. A
background job (with the usual limits, progress and Stop, one per thread at a time) reads the item,
the items around it, its evidence and the thread. On a board that explains a change, it also reads
the code snapshot. Then it replies in the thread. It never edits the board: changes it wants become a
proposal from the comment, waiting in **Suggestions** and linked from its reply.

Comments are stripped of secrets before they are stored, like transcripts. They go with their board.
A thread stays when its item is deleted, since undo can bring the item back.

Any MCP client can answer threads too: `comments_list` picks up open threads and `comment_reply`
replies or resolves. A client never writes as you, and changes still go through `board_propose`.

## Export

**Export** on any board gives Markdown, CSV (one row per item; formula-looking cells are defused),
or a self-contained HTML page (no scripts, citations as links, inferred cards labelled). Plan boards
export their notes, action items, owners, due dates and results.

## Connect Claude (MCP)

Any chat with the MCP server can work with the board. Reads, collecting and exports call no model on
the board's side: the chat does the thinking.

| Tool | Does |
|---|---|
| `board_list`, `board_read` | Read boards: sections, items, results, connections |
| `board_create` | A new board from a plan, as a route, columns or a map |
| `board_propose` | Notes, action items, groups and results that wait for you to accept or skip |
| `board_export` | Markdown, CSV or HTML |
| `sessions_list`, `transcript_add` | Find Claude Code sessions; keep a pasted transcript |
| `change_create`, `change_list`, `change_collect`, `change_timeline` | Describe finished work, collect and read its evidence |
| `whathappened_evidence`, `whathappened_write` | The chat reads the evidence pack (a long change slice by slice, with `slice: 1, 2, …`) and writes the cited board itself |
| `change_stack` | A change's PRs in dependency order, with each PR's child change and board and the overview board |
| `defense_status` | Readiness and where each area stands |
| `comments_list`, `comment_reply` | Pick up open comment threads and reply in them, optionally resolving |

Claude Code:

```bash
claude mcp add cognitive-defense-board -- node --no-warnings /Users/ezequielbenitez/projects/emb/whiteboard/packages/core/src/cli.ts mcp
```

Claude Desktop, one click: build the extension, then double-click
`packages/mcpb/cognitive-defense-board.mcpb` (or drag it into Claude Desktop, or Settings →
Extensions → Advanced settings → Install Extension…). It uses Desktop's built-in Node (v24, which has
SQLite) and the same `~/.cognitive-defense` folder. See [docs/desktop-extension.md](docs/desktop-extension.md).

```bash
npm run mcpb
```

Or by hand, with a system Node 23.6+ (don't keep both, or the tools appear twice):

```json
{
  "mcpServers": {
    "cognitive-defense-board": {
      "command": "/opt/homebrew/bin/node",
      "args": ["--no-warnings", "/Users/ezequielbenitez/projects/emb/whiteboard/packages/core/src/cli.ts", "mcp"]
    }
  }
}
```

The canvas follows changes a chat or a background job makes, live.

## Using the board

| Key | Does |
|---|---|
| Double-click the board, or N | New note |
| T | Text |
| Enter | Edit the selected item |
| P | Pen |
| L, or Shift-drag | Select an area |
| V or Esc | Back to select and pan |
| Cmd C, Cmd V, Cmd D | Copy, paste, duplicate (plain text pastes as notes) |
| Cmd G | Group the selection |
| Cmd Z, Shift Cmd Z | Undo, redo |
| Backspace | Delete |
| Scroll, pinch | Pan, zoom |

Drag from a dot on an item's edge to another item for an arrow; double-click an arrow to label it.
Dragging a group carries its members; dropping a note into a group's frame makes it a member.

## AI, only when you ask

Nothing calls a model until you click or a chat asks. These make model calls, and nothing else does:
- New from plan, Explain what happened, Suggest groups, and the route's final brief: one tool-less
  call each.
- Each graded Defense answer: one call.
- Hand to Claude, Ask about this, Run the route, and a comment that mentions `@claude`: read-only
  agents, under the limits above.

## Safety

- The server listens on 127.0.0.1 only, checks the Host header, and requires a token it makes at
  each launch and writes into the page.
- Every write goes through one door that validates and clamps input, and records a before/after
  snapshot. Undo, redo and taking back an accepted suggestion all replay those snapshots, and none
  of them overwrites an item someone changed since.
- Board text, evidence, transcripts and answers are marked as data, not instructions, everywhere a
  model or chat reads them.
- Commands run by argv with no shell, and `gh` is read-only.

## Develop

```bash
npm test
```

```bash
npm run typecheck
```

- `packages/core`:
  - the board store, layouts and plan-to-board
  - `evidence/`: adapters, redaction, the collection pipeline, provenance
  - `whathappened/`: analysis, the evidence pack, findings, layout
  - `defense/`
  - `agents/`: the runner, operations, jobs, snapshots
  - export, the MCP server, the HTTP server and the CLI
- `packages/web`: the canvas (React + xyflow). Styles follow the layer map at the top of
  `packages/web/src/styles.css`.

Commits follow Conventional Commits, checked by a hook that `npm install` turns on. See
[docs/commits.md](docs/commits.md).
