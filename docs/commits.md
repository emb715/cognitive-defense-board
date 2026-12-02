# Commit conventions

Commits follow [Conventional Commits](https://www.conventionalcommits.org/). A `commit-msg` hook
checks every message; `npm install` turns it on (`git config core.hooksPath .githooks`) and sets
`.gitmessage` as the template your editor opens with.

```
type(scope): summary

Why the change, and what a reviewer should know.
```

## The subject

- **type**, one of:
  - `feat`: something new a person can use
  - `fix`: a bug fixed
  - `docs`, `test`, `refactor`, `perf`, `style`
  - `build`, `ci`, `chore`: tooling, dependencies, repo upkeep
  - `revert`
- **scope** (optional), the area touched: `core`, `web`, `mcp`, `store`, `adapters`,
  `whathappened`, `defense`, `agents`, `docs`, `repo`. Leave it out when a change spans several.
- **summary**: imperative, lower case, no full stop. The subject line is 72 characters at most.
- A breaking change adds `!`: `refactor(store)!: replay snapshots by content`.

## The body

Optional. Leave a blank line after the subject, wrap at 100 characters, and say why rather than
what: the diff already shows what. This repo explains its own history in "What happened" boards,
so a good body is evidence later.

## Never

- `Co-Authored-By:` trailers
- "Generated with Claude Code" footers or 🤖 lines

The hook refuses these on every commit, merges included.

## Examples

```
feat(adapters): read Claude Code transcripts from ~/.claude/projects
fix(store): keep redo working after undo
docs: describe commit conventions
refactor(web)!: rename the floating toolbar pattern to .bar
```

Messages git writes itself (`Merge …`, `Revert "…"`, `fixup! …`, `squash! …`) pass as they are.

## Checking

```bash
node --test scripts/commit-msg.test.mjs
```

The rules live in `scripts/commit-msg.mjs`. To add a scope, add it there and here.
