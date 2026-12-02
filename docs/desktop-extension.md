# Claude Desktop extension

The board's MCP server also comes as a one-click Claude Desktop extension: a `.mcpb` file
([MCP Bundle](https://github.com/modelcontextprotocol/mcpb)). Install it and a Claude Desktop chat
gets the same 14 tools as `cdb mcp`, with no JSON config to edit.

It lives in `packages/mcpb/`:

| File | What it is |
|---|---|
| `manifest.json` | The bundle's manifest (spec version 0.3): how Desktop starts the server, the tool list, the data-folder setting |
| `src/server.ts` | The entry point: picks the data folder, widens `PATH` for `git`/`gh`, starts the MCP server over stdio |
| `src/no-agent-sdk.ts` | Stands in for the Claude Agent SDK inside the bundle (see below) |
| `scripts/build.mjs` | esbuild: bundles the entry and the core into one plain-ESM file, `dist/server.mjs` |
| `scripts/smoke.mjs` | Starts `dist/server.mjs` over stdio against a temp data folder and checks `tools/list` returns the 14 tools in the manifest |

## Build

```bash
npm install
npm run pack -w @cdb/mcpb     # build, validate the manifest, pack
npm run smoke -w @cdb/mcpb    # optional: start the bundle and list its tools
```

`pack` writes `packages/mcpb/cognitive-defense-board.mcpb` (about 290 KB). It holds two files,
`manifest.json` and `dist/server.mjs`; everything the server needs is in that one file, so the bundle
has no `node_modules`. Neither `dist/` nor the `.mcpb` is committed.

The pieces separately: `npm run build -w @cdb/mcpb` (bundle only), `npm run validate -w @cdb/mcpb`
(manifest only). The CLI is `@anthropic-ai/mcpb`, a dev dependency of the workspace, so
`npx mcpb info|unpack|sign ...` works from `packages/mcpb/` too.

## Install

Any of these opens Desktop's install screen, where you review the extension and its tools:

- double-click `cognitive-defense-board.mcpb`;
- drag it into the Claude Desktop window;
- **Settings → Extensions → Advanced settings → Install Extension…** and pick the file.

The one setting, **Data folder**, defaults to `~/.cognitive-defense`: the folder `cdb serve` uses,
so boards made in a chat show up on the canvas and the other way round. Pick another folder only to
keep a separate set of boards (it is passed to the server as `CDB_HOME`). Leave `cdb serve` running
if you want to watch the canvas follow the chat live; the extension itself needs no server.

If you also added the server by hand in `claude_desktop_config.json` (README, "Connect Claude"),
remove that entry, or the chat sees every tool twice.

## Update

Rebuild (`npm run pack -w @cdb/mcpb`) and install the new `.mcpb` the same way; it should replace the
extension with the same `name` (not yet tried). If Desktop keeps the old one, remove it under Settings → Extensions
first. Bump `version` in `packages/mcpb/manifest.json` with every build you install or hand on, so
Desktop and the person can tell builds apart. The boards are never affected: they live in the data
folder, not in the extension.

## Node and `node:sqlite`

The store uses `node:sqlite` (`DatabaseSync`), which Node ships unflagged from 22.13 and 23.4.

Claude Desktop runs a `"type": "node"` extension whose command is `node` on its **built-in Node**,
the one inside its Electron, unless **Settings → Extensions → Advanced settings → Use built-in
Node.js for MCP** is turned off. What we found:

- Claude Desktop 6.28899.6 (the build on this machine, December 2026) is built on Electron 45.3.3, whose
  framework names Node **v24.22.3** (from the Electron Framework binary's release URLs). The same
  binary contains `DatabaseSync` and Node's `--no-experimental-sqlite` switch, i.e. SQLite is compiled
  in and on by default. A Classmethod write-up of an earlier build saw the built-in runtime report Node
  24.22.0 on Electron 44.9.3, running as an Electron utility process
  ([dev.classmethod.jp](https://dev.classmethod.jp/articles/claude-desktop-mcpb-bundled-node-electron-runtime/)).
- The bundle was run with `tools/list` on Node 25.6, 24.21 and 22.13 (all 14 tools, `board_list`
  works) and fails on Node 20.19 with `No such built-in module: node:sqlite`.

So the bundle keeps the standard `"command": "node"` and needs no system Node: the built-in one has
`node:sqlite`. The manifest declares `compatibility.runtimes.node: ">=22.13.0"`. We did not add a
"path to a system Node" setting: it would make every person find and type a path to fix a problem the
built-in runtime does not have.

If you turned **Use built-in Node.js for MCP** off, Desktop starts your system `node` instead; that
one must be 22.13 or later, or the extension fails to start with the error above (Settings →
Extensions → the extension → logs). Turn the built-in runtime back on, or upgrade Node.

Not yet checked inside a running Claude Desktop: Electron's helper refuses to run as plain Node from
a shell, so the built-in runtime was inspected, not executed. The first install is that test.

## Why the bundle has no Claude Agent SDK

The MCP tools never call a model: the chat does the thinking. The core still imports
`@anthropic-ai/claude-agent-sdk` for the board's own model runs (`cdb serve`), and the SDK is large and
carries platform binaries. The build points that import at `src/no-agent-sdk.ts`, a stub whose
`query()` throws a clear error, and fails if the SDK ever lands in the bundle. In the core,
`createServices()` loads the model and agent runners on first use, and `cdb mcp` loads only the MCP
server's modules.

## Other notes

- `change_collect` runs `git` and `gh`. An app opened from the Dock gets a short `PATH`, so the entry
  point adds `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and `/bin` after whatever is there. `gh`
  installed elsewhere is not found; the rest of collecting still works.
- SQLite prints an `ExperimentalWarning` on Node 22–24. It goes to stderr, which Desktop keeps in the
  extension's log; it is harmless.
- The bundle is not signed (`mcpb sign` exists if it is ever shared beyond this machine).
