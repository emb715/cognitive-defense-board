# Cognitive Defense Board

Whoever ships a change should be able to explain it at a whiteboard and defend its decisions with
the code closed. This is a local-first whiteboard that Claude can read and write, growing toward
"What happened" boards (finished work, with evidence) and Defense drills.

Inspired by [hermes-whiteboard](https://github.com/Adolanium/hermes-whiteboard) (MIT). Architecture:
[docs/m0-architecture.md](docs/m0-architecture.md).

## Status

| Milestone | State |
|---|---|
| M0 research and architecture | done, option A approved |
| M1 board, canvas, plan-to-board | **done** |
| M2 adapters (sessions, git, gh) and timeline | next |
| M3 "What happened" with provenance | |
| M4 Defense mode | |
| M5 agents: run the route, hand to Claude, ask, grouping | |

## Run it

Needs Node 23.6 or newer (built-in `node:sqlite` and TypeScript type stripping; developed on Node 25).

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

Boards live in `~/.cognitive-defense/boards.db` (override with `CDB_HOME`).

## Connect Claude (MCP)

The MCP server gives any chat four tools: `board_list`, `board_read`, `board_create` (a plan laid
out as a route, columns or a map) and `board_propose` (notes, action items, groups and results that
wait on the board for you to accept or skip).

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

The canvas follows changes a chat makes, live.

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

- **New from plan** makes one tool-less model call through the Claude Agent SDK, on your Claude
  Code sign-in. It never saves a session (so it never shows up among the transcripts M2 will read)
  and never loads your settings or CLAUDE.md.
- Nothing else in M1 calls a model. Chats change boards only through proposals you review.

## Safety

- The server listens on 127.0.0.1 only, checks the Host header, and requires a token it makes at
  each launch and writes into the page.
- Every write goes through one door that validates and clamps input, and records a before/after
  snapshot. Undo, redo and taking back an accepted suggestion all replay those snapshots, and none
  of them overwrites an item someone changed since.
- Board text is marked as data, not instructions, in every tool result a chat sees.

## Develop

```bash
npm test
```

```bash
npm run typecheck
```

`packages/core`: store, layouts, plan-to-board, MCP server, HTTP server, CLI. `packages/web`: the
canvas (React + xyflow). Styles follow the layer map at the top of `packages/web/src/styles.css`.

Commits follow Conventional Commits, checked by a hook that `npm install` turns on. See
[docs/commits.md](docs/commits.md).
