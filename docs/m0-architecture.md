# M0 — Research and architecture proposal

Cognitive Defense Board. Status: **proposal, awaiting approval**. No code written yet.

---

## 1. What Hermes Whiteboard does, and how the agent reaches the board

Source: `Adolanium/hermes-whiteboard` v0.1.10 (MIT), read in full except the 7,800-line page, which was skimmed by section.

| File | What it does |
|---|---|
| `plugin.yaml` | Declares a Hermes plugin with 4 agent tools (`whiteboard_list/read/propose/create`) and 4 hooks (`pre_llm_call`, `post_llm_call`, `on_session_end`, `post_compaction`). |
| `desktop/plugin.js` | The entire board: one hand-written React file loaded by Hermes Desktop as a page and sidebar entry. Canvas, items, undo (60 steps, every change goes through one `setBoard`), layouts (route / columns / map), proposals with Accept/Skip and "take back" receipts, agent runner, i18n, export. Boards live in the Desktop plugin `storage` (key-value), max 600 items. |
| `store.py` | The meeting point between the page and chat agents, as JSON files under `plugin-data/whiteboard/`: `boards/<id>.json` (copies the page writes **only while "Chats can read my boards" is on**), `inbox/<id>.json` (what agents send; the page picks it up and acks), `links.json` (board ↔ chat id), `follow.json` (hook state). |
| `tools.py` | Agent tools. Reads come from the page's copies. `propose` never edits a board: it validates (caps: 20 notes, 8 groups, 10 actions, every item needs a `reason`) and drops an inbox entry. Every tool description says note text is data, not instructions. |
| `follow.py` | Hooks that follow a board's linked chat: show the chat's turn state on the board and tell the chat what changed on the board on the next turn. |
| `kanban.py`, `picked.py`, `dashboard/plugin_api.py` | Kanban bridge (runs `hermes kanban`, no shell), safe export writer (refuses paths in Hermes home), REST endpoints for the page. |
| `skills/boards/SKILL.md` | Teaches chat agents to read first, propose rather than decide, give reasons, and treat notes as untrusted. |

**How agents run (from the page, not the tools).** The page calls `session.create` with `hidden: true` on the Hermes gateway, sends one prompt, listens to `tool.start` / `message.delta` / `message.complete` events, counts tool calls and interrupts at **24 tool calls or 4 minutes**, with **3 concurrent** at most. Run-the-route goes section by section, batches each stop's action items 3 at a time, passes the last 6 results as context to the next stop, then writes a brief. Planning calls (layout, grouping, brief) run with no tools.

**Patterns worth keeping:** propose → inbox → human Accept/Skip with reasons; one mutation door so undo covers everything; agents in hidden sessions with hard caps; chat access off by default; board text marked untrusted in every tool.

## 2. What Claude Desktop can host today

Checked against this machine's Claude desktop app (Code tab), its bundled API types, and current docs.

| Option | Where the canvas lives | Can it hold a real whiteboard? | Claude reads/writes | Local data and processes | Verdict |
|---|---|---|---|---|---|
| **Local MCP server** (stdio), optionally packaged as a **Desktop Extension (.mcpb)** | Nowhere by itself | — | Yes, from any chat that has the server: Claude Desktop chat, Claude Code CLI, the Code tab | Full: Node or Python, git, gh, files | **Backbone.** One-click install via .mcpb. Desktop ships its own Node, so a TS server needs no install. Note: the directory no longer accepts .mcpb submissions, which only matters for public distribution. |
| **MCP App** (`ui://` resource rendered in chat) | Inline iframe in the conversation | Partly: a snapshot or a small interactive view, not a long-lived workspace | Through the same MCP server | Through the server | Nice extra for "show me the board" in chat. A bug report from 27 May 2026 says the iframe didn't render in Desktop. I haven't checked whether that's fixed. |
| **Claude Code mod** (panel beside the chat) | A pane beside the chat in the Code tab / CLI | **No.** Panes draw Box/Text/Button/Input/Svg (as a static image) on a cell grid. A `Client` region gets pointer events but no DOM | Mod hooks see every tool call and turn; `$.process`, `$.fs`, `$.http`, `$.model`, `$.agent` | Yes | Good **companion** (drill status, readiness, a `/defend` command, live capture of decisions as you work). Can't hold the canvas. Claude Code only, not Desktop chat. |
| **HTML artifact installed as an app** (`desktop` capability) | Its own app window with an icon | Yes, full DOM | Page can call Claude (`sample`, memoryless, page-defined tools) and local MCP servers (`mcp` with `host:<server>`) | With `full-access`: files, child processes, terminal | Workable, but the code is hosted on claude.ai and every republish asks for full-access again. It's a single-page publish loop, harder to test, and runs on a young API (runtime contract 0.2.x). Chats still need an MCP server to reach boards. |
| **Built-in Whiteboard artifact type** | claude.ai canvas (blocks, arrows, sections, pen, live cursors, comments) | Yes, but its format is fixed | Only sessions with the Artifact tools, through its `db` store | **No.** Boards live in claude.ai storage | Not local-first: transcript excerpts would leave the machine. You can't add Hand-to-Claude, Accept/Skip, or defense UI except as sealed 16 KB embeds with no network. **Best as an export target** for a cleaned, shareable snapshot. |

## 3. Architectures

### A. Local engine + MCP server + local web canvas (recommended)

```
 Claude Desktop chat ─┐                 ┌─ web canvas (React + xyflow), localhost
 Claude Code / Code tab ─ stdio MCP ──┐ │   opened in the Code tab's browser pane
                                      ▼ ▼   or any browser
                              ┌────────────────┐
                              │  cdb engine    │  board store + op log (undo, proposals)
                              │  (TypeScript)  │  adapters: claude-jsonl, pasted transcript,
                              │                │            git, gh, plan board
                              │                │  redaction at ingest
                              │                │  agent runner (≤3, time + tool caps)
                              └───────┬────────┘
                                      ▼
                     SQLite (WAL) in ~/.cognitive-defense/
```

- **Canvas:** React + **xyflow** (MIT): custom card components such as decision cards with evidence chips and Hand-to-Claude buttons, edges, groups, pan/zoom. A pen layer, copy/paste and undo/redo come from our own op log. Served by `cdb serve` on 127.0.0.1 with a per-launch token, and opened beside the chat in the Code tab's browser pane via `.claude/launch.json`.
- **Claude reads and writes** through MCP tools on the same engine: `board_list/read/propose/create`, `whathappened_build`, `defense_*`. Proposals land in an inbox and wait for Accept/Skip (the Hermes pattern). Board text is marked untrusted in every tool result.
- **Data:** one SQLite file (WAL), so the stdio MCP process and the web server can both open it safely. Everything is cleaned of secrets **before** it's written. Raw transcripts are never copied, only cleaned excerpts plus a pointer back (`sessionId` + timestamp + line).
- **Agents:** the engine spawns headless Claude Code agents through the Claude Agent SDK (fallback: `claude -p --output-format stream-json`). It counts tool calls from the stream and aborts at the cap, enforces a time limit, runs at most 3 at once, and gives them read-only tools by default (Read, Grep, Glob, `git log/show/blame`). Agents can read the repo, which "What happened" and defense grading need. Nothing starts until you click or ask.
- **Packaging:** the npm workspace builds an `.mcpb` for Claude Desktop, and `claude mcp add` covers Claude Code.
- **+** Fully local, normal tooling and tests, works from any chat, real code-reading agents, matches your leaning.
- **−** In Desktop's **Chat** tab the canvas is a separate browser window (the beside-the-chat pane is the Code tab's). One small local server to start, which the MCP server can launch on first use.

### B. Installed artifact app as the whole product

The canvas and logic go in one HTML artifact with `desktop` full-access. It reads `~/.claude/projects` and runs git/gh through `childProcess`, calls Claude through `sample` (with page-defined tools for agents), and stores JSON files on disk. A small MCP server is still needed so chats can read boards.

- **+** Feels native: its own window and icon, and model calls without a CLI.
- **−** The code lives on claude.ai and full-access is asked again on every new version. It's hard to unit-test, and `sample` agents only get the tools we write by hand, so they can't freely explore the repo. You end up writing most of A's engine anyway, just inside a page. The capability API is young.

### C. Built-in Whiteboard type + local ingest MCP

The MCP server does ingestion and analysis, and Claude writes cards into a Whiteboard artifact through its db store.

- **+** Least UI work, plus live cursors, comments and sharing for free.
- **−** Board content (including transcript-derived text) is stored on claude.ai, which breaks local-first. The element format is fixed: no Accept/Skip, Hand-to-Claude, readiness map or drill UI. Only sessions with the Artifact tools can write it. Part 1's agent features don't fit.

## 4. Recommendation

**A, in TypeScript.** The reasons:
1. It's the only option that is local-first, testable, and reachable from every Claude surface at once.
2. TypeScript gives one language across the MCP SDK, xyflow and the .mcpb runtime, which ships Node.
3. "What happened" and Defense mode need agents that can read code and git history. Headless Claude Code gives that, with real tool caps.

Then borrow from the other options later instead of choosing them now:
- **C as an export target** (M3+): "Publish cleaned snapshot to a Whiteboard artifact", only on explicit click.
- **A Claude Code mod as a companion** (M4/M5, optional): a pane with drill status and readiness, a `/defend` command, and hooks that mark decisions as they happen in a session.
- **An MCP App view** (optional): an inline board snapshot in chat, once rendering in Desktop is confirmed.

## 5. Core model (sketch, to be refined in M1)

- `boards`, `items` (note, group, arrow, text, action, card, stroke), `ops` (append-only; undo/redo walks it; every op has an actor: you / Claude proposal / agent).
- `proposals` → `proposal_items` (with `reason`, state pending/accepted/skipped, receipt for take-back).
- `evidence` (kind: `commit`, `file_line`, `pr_comment`, `session_msg`, `plan_item`; ref fields such as SHA+path+line, URL, sessionId+timestamp+uuid; cleaned excerpt; content hash) and `card_evidence`. **"Inferred" is computed** (a card with zero evidence rows), not a flag anyone can set.
- `sources` (adapter, scope, fetched_at, cursor) so re-ingest is incremental.
- `drills`, `questions` (area, kind: why-X-not-Y / failure / data-flow / why-touched, evidence ids), `answers`, `grades`, `area_status` (defended / shaky / can't explain), `study_cards`, readiness per change.

**Adapter contract:** `discover(scope) → refs`, `fetch(ref) → records`, `redact(records)`, `toTimelineEvents()`, `toEvidence()`. Each has its own fixture-based tests.

**Notes on the Claude Code transcripts on this machine:** 1,295 `.jsonl` files (1.3 GB) under `~/.claude/projects/<cwd-slug>/`, with subagent transcripts under `<session>/subagents/`. Worktrees get their own slug (`…--claude-worktrees-…`), so one repo's work spans several folders. Records include `user`/`assistant` messages (text, thinking, tool_use, tool_result), `gitBranch`, `cwd`, timestamps and `uuid`s, which cover provenance. They also include `api-request-blob` and full tool results, which the adapter will **drop or redact before storing**.

## 6. Risks

- **Secret leakage from transcripts:** redaction runs at ingest. Known token patterns (Anthropic, GitHub, AWS, Slack, JWT, PEM blocks, `KEY=value` in env-like output) plus an entropy check. `api-request-blob` records are dropped, and test fixtures contain planted secrets.
- **Token cost of "What happened" on large ranges:** deterministic pre-processing first (git stats, file clusters, PR threads), then model calls over compact evidence packs, with a budget shown before you click.
- **Transcript format drift:** the adapter is version-tolerant and skips unknown record types.
- **Graded answers being too lenient or too harsh:** the grader sees only the evidence pack and must quote the evidence it used. Every grade links back.

## 7. Open questions for you

1. Approve **A + TypeScript**?
2. Data home: one global `~/.cognitive-defense/` (recommended), or per repo in a gitignored `.cdb/`?
3. Agent runtime: Claude Agent SDK (recommended) or plain `claude -p`?
4. Canvas: xyflow (recommended for rich cards) or Excalidraw (better freehand feel, harder custom cards)?
5. First real test: is `~/projects/ao-next` the Argentum Online server repo? There's no Claude Code session folder for it under `~/.claude/projects`. Were those sessions run from another path or tool?

## Sources

- [Hermes Whiteboard](https://github.com/Adolanium/hermes-whiteboard)
- [Anthropic: Desktop Extensions](https://www.anthropic.com/engineering/desktop-extensions)
- [Claude docs: MCP Bundles (.mcpb)](https://claude.com/docs/connectors/building/mcpb)
- [Help Center: Local MCP servers on Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)
- [MCP blog: MCP Apps (2026-01-26)](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)
- [MCP Apps overview](https://modelcontextprotocol.io/extensions/apps/overview)
- [ext-apps issue #671 (rendering in Claude Desktop)](https://github.com/modelcontextprotocol/ext-apps/issues/671)
- Local: Claude Code mod API types (plugin-authoring skill), artifact runtime capability types (contract 0.2.100), Whiteboard artifact type instructions.
