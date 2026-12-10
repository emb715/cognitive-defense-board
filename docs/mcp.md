# Use the board from Claude (MCP)

The board ships an MCP server, so Claude Code, Claude Desktop or any MCP client can read boards,
explain changes and answer comments. Reads, collecting and exports call no model on the board's
side: the chat does the thinking. Changes a chat wants to make wait in the board's **Suggestions**
for you to accept.

## Set it up

**Claude Code**, from the folder you cloned this repository into:

```bash
claude mcp add cognitive-defense-board -- node --no-warnings "$PWD/packages/core/src/cli.ts" mcp
```

**Claude Desktop**, one click: build the extension, then double-click
`packages/mcpb/cognitive-defense-board.mcpb` (or drag it into Claude Desktop, or Settings →
Extensions → Advanced settings → Install Extension…). It uses Desktop's built-in Node and the same
`~/.cognitive-defense` folder. See [desktop-extension.md](desktop-extension.md).

```bash
npm run mcpb
```

**Any other MCP client**, with a system Node 23.6+ (don't add both this and the extension, or the
tools appear twice):

```json
{
  "mcpServers": {
    "cognitive-defense-board": {
      "command": "node",
      "args": ["--no-warnings", "/absolute/path/to/this/repo/packages/core/src/cli.ts", "mcp"]
    }
  }
}
```

The canvas follows what a chat changes, live.

## Tools

| Tool | Does |
|---|---|
| `board_list`, `board_read` | Read boards: sections, items, results, connections |
| `board_create` | A new board from a plan, as a route, columns or a map |
| `board_propose` | Notes, action items, groups and results that wait for you to accept or skip |
| `board_export` | Markdown, CSV or HTML |
| `sessions_list`, `transcript_add` | Find Claude Code sessions; keep a pasted transcript |
| `change_create`, `change_list`, `change_collect`, `change_timeline` | Describe finished work, collect and read its evidence |
| `whathappened_evidence`, `whathappened_write` | Read the evidence pack (a long change slice by slice, with `slice: 1, 2, …`) and write the cited board |
| `change_stack` | A change's PRs in dependency order, with each PR's board and the overview |
| `defense_status` | Readiness and where each area stands |
| `comments_list`, `comment_reply` | Pick up open comment threads (a pin's has its spot and the items near it) and reply, optionally resolving |

## Things to ask

- "Explain PR #42 in my-service on the board."
- "Read the board for the refunds change and tell me which decisions the agent picked alone."
- "Go through the open comments on that board and answer them."
- "Propose grouping the risk cards by area."
