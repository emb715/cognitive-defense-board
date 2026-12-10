import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Where everything lives. One folder for all repos; override with CDB_HOME (tests use a temp dir). */
export function dataHome(): string {
  const home = process.env.CDB_HOME || join(homedir(), '.cognitive-defense')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  return home
}

const SCHEMA = `
create table if not exists meta (key text primary key, value text not null);
insert or ignore into meta(key, value) values ('clock', '0'), ('schema', '1');

create table if not exists boards (
  id text primary key,
  name text not null,
  layout text not null,
  created_at integer not null,
  updated_at integer not null,
  rev integer not null default 0
);

create table if not exists items (
  board text not null references boards(id) on delete cascade,
  id text not null,
  kind text not null,
  data text not null,
  z integer not null,
  rev integer not null,
  primary key (board, id)
);

-- Every mutation is one batch. entries: [{id, before, after}] full item snapshots (null = absent).
-- state: applied | undone | dropped (an undone batch a newer edit replaced) | reverted (taken back out of order)
create table if not exists batches (
  id integer primary key autoincrement,
  board text not null references boards(id) on delete cascade,
  actor text not null,
  at integer not null,
  undoable integer not null,
  state text not null,
  label text,
  entries text not null
);
create index if not exists batches_board on batches(board, id);

create table if not exists proposals (
  id text primary key,
  board text not null references boards(id) on delete cascade,
  src text not null,
  summary text not null,
  at integer not null
);

-- Evidence. A change is a piece of finished work: a scope (sessions, commits, branch, PRs, dates).
create table if not exists changes (
  id text primary key,
  name text not null,
  scope text not null,
  created_at integer not null,
  updated_at integer not null,
  collected_at integer,
  warnings text not null default '[]',
  board text
);

-- One row per source item, shared by every change that covers it. Secrets stripped before insert.
create table if not exists records (
  id text primary key,
  source text not null,
  kind text not null,
  at integer not null,
  ref text not null,
  title text not null,
  text text not null,
  meta text not null,
  redactions integer not null default 0,
  fetched_at integer not null
);
create index if not exists records_at on records(at);

create table if not exists change_records (
  change text not null references changes(id) on delete cascade,
  record text not null,
  primary key (change, record)
);

create table if not exists links (
  src text not null,
  dst text not null,
  why text not null,
  primary key (src, dst, why)
);
create index if not exists links_dst on links(dst);

-- Pasted or exported chats, stored already stripped of secrets.
create table if not exists transcripts (
  id text primary key,
  name text not null,
  text text not null,
  imported_at integer not null,
  redactions integer not null default 0
);

-- Defense drills: questions asked about a change, answers given with the code closed, and grades.
create table if not exists drills (
  id text primary key,
  change text not null references changes(id) on delete cascade,
  board text not null,
  started_at integer not null,
  finished_at integer,
  readiness real,
  questions text not null
);

create table if not exists drill_answers (
  id text primary key,
  drill text not null references drills(id) on delete cascade,
  question text not null,
  answer text not null,
  grade text not null,
  at integer not null
);

-- What the person re-read while studying a change: evidence records they opened.
create table if not exists studied (
  change text not null references changes(id) on delete cascade,
  record text not null,
  at integer not null,
  primary key (change, record)
);

-- A PR stack: a change covering several PRs gets one child change per PR, in dependency order.
-- Deleting either end drops the link; the child change itself stays (it is a change in its own right).
create table if not exists change_children (
  parent text not null references changes(id) on delete cascade,
  child text not null references changes(id) on delete cascade,
  position integer not null,
  primary key (parent, child)
);

-- The overview board of a parent's PR stack. The parent's own combined board stays in changes.board.
create table if not exists stacks (
  parent text primary key references changes(id) on delete cascade,
  board text not null
);

-- Readiness tracking per change: off until the person turns it on (or takes a test). With no row,
-- a change that already has tests counts as on.
create table if not exists readiness (
  change text primary key references changes(id) on delete cascade,
  enabled integer not null,
  at integer not null
);

create table if not exists proposal_items (
  id text primary key,
  proposal text not null references proposals(id) on delete cascade,
  seq integer not null,
  payload text not null,
  reason text not null,
  state text not null,
  receipt integer
);

-- Comment threads. A thread is its first comment (id = thread); replies share its thread id.
-- item is the board item it is about, or null for the whole board. Threads stay when their item is
-- deleted (an undo can bring the item back) and go with the board. resolved is kept on the first
-- comment. proposal links an agent's reply to the changes it suggested. Secrets stripped before insert.
-- x, y place a pin: a thread anchored to a spot on the board (flow coordinates, kept on the first comment).
create table if not exists comments (
  id text primary key,
  board text not null references boards(id) on delete cascade,
  thread text not null,
  item text,
  author text not null,
  text text not null,
  at integer not null,
  resolved integer not null default 0,
  proposal text,
  redactions integer not null default 0,
  x real,
  y real
);
create index if not exists comments_board on comments(board, thread);
`

export function openDb(path = join(dataHome(), 'boards.db')): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;')
  db.exec(SCHEMA)
  migrate(db)
  return db
}

/** Columns added after a table was first made: `create table if not exists` leaves an old table as it was. */
const ADDED: Array<[table: string, column: string, type: string]> = [
  ['comments', 'x', 'real'],
  ['comments', 'y', 'real']
]

function migrate(db: DatabaseSync): void {
  for (const [table, column, type] of ADDED) {
    const columns = db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>
    if (!columns.some(c => c.name === column)) db.exec(`alter table ${table} add column ${column} ${type}`)
  }
}
