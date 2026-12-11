# Guide

Everything the board does, in detail. Start with the [README](../README.md) for the short version.

- [Explain a change](#explain-a-change)
- [What's on a "What happened" board](#whats-on-a-what-happened-board)
- [Reading a big board](#reading-a-big-board)
- [Readiness and test mode](#readiness-and-test-mode)
- [The brief](#the-brief)
- [Comments and @claude](#comments-and-claude)
- [Planning boards and agents](#planning-boards-and-agents)
- [Your own diagrams](#your-own-diagrams)
- [Export](#export)
- [Appearance](#appearance)
- [Keyboard](#keyboard)
- [When a model is called](#when-a-model-is-called)
- [Safety](#safety)

## Explain a change

### Start

**Explain a change** (top bar or the Boards menu) takes one line:

| You type | It means |
|---|---|
| `https://github.com/owner/repo/pull/123` | That PR; the board finds your local clone from its git remote |
| `owner/repo#123`, `repo#123`, `#123 #124` | PRs (pick the repo once if it can't tell) |
| a branch name | The branch's commits not on the default branch |
| `abc123..def456` | A commit range |

Recent repos are listed, so you rarely type a path. **More options** adds dates, Claude Code
sessions on this computer, pasted transcripts (Claude.ai export JSON, JSONL, or `User:` / `Claude:`
text), the plan board it started from, and paths to focus on.

**Collect and explain** does both steps in one background job, with progress, and opens the board.
**Just collect** stops after collecting.

### Collect

Everything is read locally and read-only:

- **Claude Code sessions** from `~/.claude/projects`: prompts, answers, edited files, commits made.
- **git**: commits, per-file hunks, blame on the lines each commit replaced, branches and tags.
- **GitHub via `gh`**: PR bodies, review threads with file:line, reviews, CI checks, closing issues.
- **The plan board**: sections, notes, action items and results.

Secrets are stripped before anything is stored: known key formats, private keys, JWTs, credentials
in URLs, `KEY=value` secrets, and long random strings next to words like "token". The timeline
shows every record by day and source, each with its citation.

### Explain

The board scans a snapshot of the code at the change's last commit for code that depends on it,
then one model call reads an evidence pack where every item has a handle and writes the findings.

- **Long changes** are read in up to 6 time slices (3 at once), each writing notes with the same
  handles, then merged in one more call. Anything still too big drops its lowest-value records and
  says how many.
- **Explain again** rebuilds the board in place as one undo step, keeping your own notes.
- **Explain each PR** (two or more PRs) gives each PR its own board, in dependency order, under an
  overview board joining them with "builds on" arrows.

### Provenance

Every card cites its evidence: a commit and file:line (linked to GitHub at that commit), a PR or
review comment, a session message, or a plan item. A card with none is labelled **inferred**.
Handles a model invents are dropped. Arrows cite theirs too: an import arrow its import lines, a
"changed together" arrow the shared commits. Hover a source chip to see what it points to.

## What's on a "What happened" board

Sections in reading order. Diagram cards are drawn from the board's own cards, so they follow your
edits, and the brief draws the same pictures.

| Section | What it shows |
|---|---|
| **Summary** | The change in two to four sentences |
| **How it works** | A **system context** diagram (the system, its neighbours and outside actors, changed parts highlighted), then the parts and their numbered data flows |
| **Sequences** | 1–3 key scenarios as lifelines. Each step is found at its real line of code in the change's last commit; a step that can't be found says so |
| **Lifecycles** | State diagrams for anything the change moves through states, with each transition's trigger and guard, found in the code like sequence steps |
| **Change map** | A **heat map** (areas sized by lines changed), one card per area, and arrows: "uses (N imports)" where one area imports another, "changed together" where they only share commits |
| **Before and after** | The most-changed source files as real diffs, side by side |
| **System impact** | A **dependency graph** (outside areas that depend on the change, joined to the parts they use), then each dependent area cited at file:line |
| **What was asked for** | Requests from you, reviewers or the plan |
| **Decisions** | An **options matrix** (each decision's options against its criteria, the winner outlined), then each decision: what won, what lost, why, the trade-offs, which request it serves, and **"Red flag: the agent picked it"** when only the AI gave a reason |
| **Data structures** | A **data model** (fields, keys, relations with cardinality), then each structure: shape, reads and writes, cost, why |
| **Trust boundaries** | A **threat model** (trust zones, untrusted inputs crossing in, each labelled with its check, gaps in red), then each boundary |
| **Failure modes, invariants** | How it breaks, what the user sees and the signal; what the code now relies on |
| **Risks, loose ends, follow-ups** | A **risk matrix** by likelihood and impact, then each item |
| **Plan vs. actual** | What was planned and what shipped |
| **Timeline** | A **timeline strip** (sessions, commits, PRs, reviews, failed checks per day), then one card per day |
| **Glossary** | Domain terms; they're also underlined on the board with their meaning on hover |

## Reading a big board

- **Summary tab** (opens first): the change in short, its scope, its size in figures, **Open the
  brief**, and every section a click away.
- **Tour**: walks the sections in order; arrow keys or Space to move, Esc to stop.
- **Filters**: pick an area or a kind; everything else dims and Next/Previous visits each match.
  A heat-map tile or dependency box offers "Filter to" its area.
- **Folding**: long cards show a line or two and open in place; **Expand all / Collapse all**.
- **Hover previews**: any source chip shows the code line, commit, review or message behind it.
- **Sections** move by their title bar, so dragging inside one pans the board.
- **Minimap**: off by default, toggled from the zoom controls.

## Readiness and test mode

**Readiness** is a switch at the bottom of the Summary tab, per change, off by default. Off, the
board and brief only explain. On (or once you take a test), a **Readiness** tab shows your score,
the five questions, and the top things to re-read, and cards carry defended / shaky / can't-explain
marks.

**Test yourself** (Readiness tab or top bar) hides the board's answers and asks the five questions
first, then data flows, lifecycles, why a file is touched and what is still risky. **Stop testing**
or Esc leaves any time; answers so far count, and the rest waits for **Continue**.

Answers are graded for **reasons, not recall**: never function names or config values. Each
question has what a confident answer names and a red flag to catch (reading the code aloud, "the
agent picked it", "we validate input" without saying where, "it has tests"); a red flag caps the
answer at shaky. A grade says what you covered and missed, what the evidence contradicts, and what
to re-read; a shaky answer gets one sharper follow-up. Each answer marks the board right away and
adds study cards for weak areas. Readiness is the average over the five questions.

## The brief

**Open the brief** (Summary or Readiness tab; download as HTML or Markdown): one page with every
diagram, the decisions with who said what behind them, boundaries, data, failures, impact and
churn charts, before/after diffs, risks and the timeline. With readiness on it also holds your
score, your answers and what they missed, and a re-read list. It runs no scripts and cites
everything.

## Comments and @claude

Comment on any card, note, section or arrow, or on the board. A badge shows open comments; the
**Comments** tab lists threads, where you reply and resolve.

The **Comment** tool (`C`) comments right where you click: on an item it opens a thread on that
item; anywhere else it drops a **pin** and asks for the first comment there (`Esc` cancels). A pin
shows its comment count and moves with the board; click it to open its thread, drag it to move it.
Resolved pins leave the board. Pins stay in test mode, showing only their count.

Mention **`@claude`** to ask an agent: it reads the item, what's around it, its evidence and the
thread (and the code snapshot on an explained board) and replies. For a pin, it reads the cards
nearest to it. It never edits the board: a
change it wants waits in **Suggestions**, linked from its reply. Comments are stripped of secrets
like transcripts. MCP clients can pick threads up with `comments_list` and `comment_reply`.

## Planning boards and agents

**New from plan** lays a plan out as a route, columns or a map. Then:

- **Hand to Claude**: an agent does a note or action item and posts the result next to it.
- **Ask about this**: select items (or drag an area with `L`) and ask.
- **Suggest groups**: groupings and next steps with reasons, waiting in **Suggestions**.
- **Run the route**: agents work each stop in order, passing results on, then write a final brief.

Agents only read (Read, Grep, Glob, web search) and work on a snapshot of the code at the change's
last commit, built from git objects, never your checkout. A hook keeps every read inside the
snapshot. Limits: 3 at once, 4 minutes and 24 tool calls each; past the call limit an agent answers
with what it has. Every run has a Stop. Agent sessions are never saved.

**Suggestions** are changes Claude or a chat proposes: each waits with its reason for you to
accept or skip, and an accepted one can be taken back.

## Your own diagrams

**Add diagram** on the canvas drops a flow, sequence, lifecycle, options matrix, data model, risk
matrix or threat model card with an editable example. The card's text is the diagram: edit it and
the drawing follows; a hint shows the format if the text stops parsing.

## Export

Markdown, CSV (one row per item; formula-looking cells are defused) or a self-contained HTML page
(no scripts, citations as links, inferred cards labelled).

## Appearance

The palette button in the top bar sets how the app looks on this computer: **Theme** (System, Light
or Dark), the **Board background** and the **Accent** colour used for selection, highlights, pins and
the active tab. Each has presets and a colour wheel for any colour; **Reset to the defaults** goes back.
Text on the board follows the theme, so pick a light background for Light and a dark one for Dark.

The defaults are the design tokens in `packages/core/src/design/tokens.ts`, shared with the docs site
and the exported pages.

## Keyboard

| Key | Does |
|---|---|
| Double-click the board, or N | New note |
| T | Text |
| Enter, or double-click | Edit the selected item |
| P | Pen |
| C | Comment: on an item, or a pin anywhere else |
| L, or Shift-drag | Select an area |
| V or Esc | Back to select and pan |
| Cmd C, Cmd V, Cmd D | Copy, paste, duplicate (plain text pastes as notes) |
| Cmd G | Group the selection |
| Cmd Z, Shift Cmd Z | Undo, redo |
| Backspace | Delete |
| Scroll, pinch | Pan, zoom |

Drag from a dot on an item's edge to another item for an arrow; double-click an arrow to label it.

## When a model is called

Only these, and only when you act:

- **Explain**, **Collect and explain**, **New from plan**, **Suggest groups**, a route's final brief:
  one call each (long changes: one per slice plus a merge).
- **A graded test answer**: one call ("I don't know" needs none).
- **Hand to Claude, Ask about this, Run the route, an `@claude` comment**: read-only agents.

If your Claude sign-in has expired, the board says so and how to sign in again.

## Safety

- The server listens on 127.0.0.1 only, checks the Host header and requires a per-launch token.
- Every write goes through one door that validates input and records before/after snapshots;
  undo, redo and take-back replay them without overwriting someone else's later change.
- Board text, evidence, transcripts and answers are data, never instructions, wherever a model or
  chat reads them.
- Commands run without a shell, and `gh` is used read-only.
