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
3. **Explain what happened.** One model call over an evidence pack where every item has a handle.
   The board shows:
   - a summary
   - a **change map**: areas by churn, joined where they changed together, with before and after
   - **decisions**: what was decided, the alternatives, why, the trade-offs
   - **invariants and contracts**: what the change relies on, and what breaks if that stops holding
   - **risks, loose ends and follow-ups**, failing checks included
   - **plan vs. actual**
   - a **timeline**

   **Every card cites its evidence**: a commit and file:line (linked to GitHub at that commit), a PR
   or review comment URL, a session id and time, or a plan item. A card with none is labelled
   **inferred**. Handles a model invents are dropped, so an unsupported claim never looks supported.

## Defense mode

On a "What happened" board, open **Panel → Defense** and start a drill. Claude plays a tough
reviewer:
- "Why X instead of Y?"
- "What breaks if Z stops holding?"
- "Walk me through the data flow from A to B."
- "Why is this file touched?"
- "What is still risky?"

While a drill runs, closed-book mode blurs the board. Each answer is graded against the evidence in
one model call, and "I don't know" needs none. A grade says what you covered, what you missed, what
the evidence contradicts, and exactly what to re-read.

Finishing marks each area on the board **defended**, **shaky** or **can't explain**, and adds
**study cards** for weak areas, each pointing to the commits, lines and comments to re-read. Each
change keeps a **readiness score**: the average over all its areas, unasked ones counting as zero.
Drill history is saved, and an unfinished drill picks up where you left it. **Download defense
brief** gives a one-page Markdown to read before a review.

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
or sends messages. On a board that explains a change, they read a **snapshot of the code at the
change's last commit**, built from git objects, because your checkout may be on another commit. The
snapshot holds the folders the change touched, text-sized files only, and your repository is never
touched. Agent sessions are never saved, so they never show up among the transcripts the board reads.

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
| `whathappened_evidence`, `whathappened_write` | The chat reads the evidence pack and writes the cited board itself |
| `defense_status` | Readiness and where each area stands |

Claude Code:

```bash
claude mcp add cognitive-defense-board -- node --no-warnings /Users/ezequielbenitez/projects/emb/whiteboard/packages/core/src/cli.ts mcp
```

Claude Desktop (chat): add to `~/Library/Application Support/Claude/claude_desktop_config.json`,
using a system Node 23.6+ (a one-click `.mcpb` bundle comes later):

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
- Hand to Claude, Ask about this, Run the route: read-only agents, under the limits above.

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
