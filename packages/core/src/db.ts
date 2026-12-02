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

create table if not exists proposal_items (
  id text primary key,
  proposal text not null references proposals(id) on delete cascade,
  seq integer not null,
  payload text not null,
  reason text not null,
  state text not null,
  receipt integer
);
`

export function openDb(path = join(dataHome(), 'boards.db')): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;')
  db.exec(SCHEMA)
  return db
}
