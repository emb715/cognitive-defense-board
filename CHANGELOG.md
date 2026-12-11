# Changelog

## 0.2.1 · 2026-12-11

### Board
- The mouse wheel pans the board over a card, and a pinch or Ctrl-wheel zooms it. A card with more text to show still scrolls first, then hands the wheel back to the board.
- Drag the parts of a "How it works" drawing or a flow diagram card to rearrange them. The arrows follow, the places are kept on the card, and a move can be undone. **Reset layout** puts every part back where the flows place it.

## 0.2.0 · 2026-12-11

The first release. A local whiteboard for explaining and defending a change you shipped.

### Explain a change
- Paste a PR link, a branch or a commit range; the board finds the local clone, collects the commits, the PR, its reviews and your AI sessions, and lays out a "What happened" board in one background job.
- Every card cites its evidence: a commit, a line, a review comment. Hover a citation to see the code.
- Diagrams drawn from the change: system context, how it works, sequences, lifecycles, data model, threat model, options and risk matrices, before and after, a timeline and a glossary.

### Read and defend it
- A Summary tab, a guided tour, filters and foldable cards for big boards.
- Readiness and test mode: the answers hide, you answer as you would at a whiteboard, and Claude grades reasons, not recall, with sharper follow-ups for vague answers.
- A brief that keeps your answers, what you missed and the evidence to re-read.

### Work with Claude
- Comment threads and pins anywhere on the board; mention @claude to get an answer in the thread.
- Claude suggests changes and never edits the board itself: you accept or skip each one.
- Plan boards: describe a plan and Claude lays it out as a route, columns or a map; agents can work each stop.
- The same boards from Claude Code (MCP) and Claude Desktop (the `.mcpb` extension).

### Look and feel
- One design system shared by the app, exported pages and the docs site.
- An Appearance menu: light, dark or system, any board background and any accent colour.

### Safety
- Local-first: boards live on your computer.
- Nothing calls the model until you click or ask.
- Secrets and tokens are stripped from transcripts before they are stored or shown.
