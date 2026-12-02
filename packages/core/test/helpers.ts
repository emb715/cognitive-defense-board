import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.ts'
import { BoardStore } from '../src/store.ts'

/** A fresh store in its own temp folder. */
export function freshStore(): { store: BoardStore; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cdb-test-'))
  const path = join(dir, 'boards.db')
  return { store: new BoardStore(openDb(path)), path }
}

export const note = (text: string, x = 0, y = 0, extra: Record<string, unknown> = {}) =>
  ({ kind: 'note', text, color: 'yellow', x, y, w: 200, h: 120, ...extra }) as const
