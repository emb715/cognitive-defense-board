# Cognitive Defense Board

**Explain and defend a change you shipped, with the code closed.**

A local whiteboard that turns a finished change (its commits, PRs, reviews and AI sessions) into a
board you can read in minutes, where every card cites its evidence. When you want, it tests you on
it like a tough reviewer.

**Website:** [cognitive-defense-board.vercel.app](https://cognitive-defense-board.vercel.app) ·
**Latest release:** [v0.2.0](https://github.com/emb715/cognitive-defense-board/releases/latest) ([changelog](CHANGELOG.md))

## Watch it

[![The whole tour: from a pull request to a board you can defend (2:45)](docs/media/demo-poster.jpg)](https://github.com/emb715/cognitive-defense-board/releases/download/demo/demo-full-voice.mp4)

**[The whole tour](https://github.com/emb715/cognitive-defense-board/releases/download/demo/demo-full-voice.mp4)** (2:45), or one feature at a time:
[Explain a change](https://github.com/emb715/cognitive-defense-board/releases/download/demo/clip-1-explain-a-change-voice.mp4) (0:31) ·
[Read a big board](https://github.com/emb715/cognitive-defense-board/releases/download/demo/clip-2-read-a-big-board-voice.mp4) (0:49) ·
[Test yourself](https://github.com/emb715/cognitive-defense-board/releases/download/demo/clip-3-test-yourself-voice.mp4) (0:49) ·
[Comment and ask Claude](https://github.com/emb715/cognitive-defense-board/releases/download/demo/clip-4-comment-and-ask-claude-voice.mp4) (0:34) ·
[Plan boards](https://github.com/emb715/cognitive-defense-board/releases/download/demo/clip-5-plan-boards-voice.mp4) (0:39).
All are on the [demo release](https://github.com/emb715/cognitive-defense-board/releases/tag/demo), and on the
[website](https://cognitive-defense-board.vercel.app/videos/).

## Try it in two minutes

Needs Node 23.6+ and `git` (`gh` signed in for GitHub evidence; your Claude Code sign-in for model
calls).

```bash
npm install
```

```bash
npm run build
```

```bash
npm run kitchensink
```

```bash
npm run serve
```

`kitchensink` builds a demo board from a small made-up repository (a refunds feature with real git
history) and prints its link. It shows every component, with no model call. Then open
http://127.0.0.1:4319. You can also skip that step: **Load the demo board** on the home screen (or
in the Boards menu) builds the same board.

## What you can do

| You want to… | Do this |
|---|---|
| **Explain a change** | **Explain a change** (top bar), paste a PR link, `#123`, a branch or a commit range, then **Collect and explain** |
| **Read it fast** | The **Summary** tab: the change in short, its size, and every section a click away. **Tour** walks the board in order; filters dim everything outside one area |
| **Check a claim** | Hover any source chip: the code line, commit, review or message behind it |
| **Test yourself** | **Test yourself** hides the answers and asks the five whiteboard questions; answers are graded on reasons, not recall |
| **Prepare for a review** | **Open the brief**: one page with every diagram, decision and risk, to read or send |
| **Discuss it** | Comment on any card; mention `@claude` for an answer or a suggested change, which waits for your yes |
| **Plan work** | **New from plan**, then hand notes to Claude or run the route |
| **Add your own diagram** | **Add diagram** on the canvas: flow, sequence, lifecycle, options, data model, risk or threat model |

## What the board shows

Every "What happened" board answers the **whiteboard test**:

| Question | On the board |
|---|---|
| How does it work? | System context, a parts-and-flows diagram, sequence diagrams linked to code lines, lifecycles |
| Why X and not Y? | Decisions with the options that lost, an options matrix, and a log of what was asked for versus what the agent chose alone |
| What if an actor is hostile? | A threat model: trust zones, untrusted inputs crossing them, the check that stops each, gaps in red |
| What data structure, and why? | Data structure cards led by a data model (fields and relations) |
| Where does it fail? | Failure modes, invariants, and a risk matrix |

Plus a change heat map, real import arrows between areas, a dependency graph of code outside the
change, before/after diffs, a timeline strip, plan vs. actual and a glossary.
[The guide](docs/guide.md) describes each one.

## How it behaves

- **Every claim is cited.** Cards and arrows link the commit and line, PR, review or message they
  rest on; anything without evidence says "inferred".
- **Local first.** Everything lives in `~/.cognitive-defense/` (or `CDB_HOME`); the server listens
  on 127.0.0.1 only. It offers the git repositories it finds under your home folder (or
  `CDB_REPO_HOME`).
- **Secrets stay out.** Keys, tokens and passwords are stripped before anything is stored or shown.
- **No model call until you ask.** Only a button that says so, a test answer, an `@claude` comment
  or a chat calls a model.
- **Agents are read-only and limited:** 3 at once, 4 minutes and 24 tool calls each, inside a code
  snapshot.
- **You approve every change Claude suggests**, and can take it back.
- **Readiness is opt-in.** Scores and defended/shaky marks appear only once you turn it on.

## Use it from Claude

The board's MCP server lets Claude Code, Claude Desktop or any MCP client read boards, explain
changes and answer comments. From this folder:

```bash
claude mcp add cognitive-defense-board -- node --no-warnings "$PWD/packages/core/src/cli.ts" mcp
```

For Claude Desktop, `npm run mcpb` builds a one-click extension. Details: [docs/mcp.md](docs/mcp.md).

## Docs

- [Guide](docs/guide.md): every feature in detail
- [MCP tools](docs/mcp.md) and [the Desktop extension](docs/desktop-extension.md)
- [Overview page](docs/overview.html): a visual tour with a short tutorial
- The [website](https://cognitive-defense-board.vercel.app): `npm run site` builds these docs and the videos into one site at http://localhost:4350
  ([site/](site/content.json); a new video or doc is one entry in `site/content.json`)
- [Architecture](docs/m0-architecture.md) and [commit conventions](docs/commits.md)

## Develop

```bash
npm test
```

```bash
npm run typecheck
```

`packages/core` holds the store, evidence adapters, explanation, readiness, agents and the HTTP
and MCP servers; `packages/web` holds the canvas (React + xyflow), with styles following the map at
the top of `packages/web/src/styles.css`. Colours, type and spacing come from one set of design tokens,
`packages/core/src/design/tokens.ts`, shared by the app, the docs site and the exported pages. Commits follow Conventional Commits, checked by a hook
that `npm install` turns on.

Inspired by [hermes-whiteboard](https://github.com/Adolanium/hermes-whiteboard) (MIT).
