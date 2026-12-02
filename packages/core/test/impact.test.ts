import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { impactOf, type ChangedFile } from '../src/whathappened/impact.ts'

function tree(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'cdb-impact-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const mod = (path: string, from: number, lines: number, status: ChangedFile['status'] = 'M'): ChangedFile => ({
  path,
  status,
  hunks: [{ newStart: from, newLines: lines, oldStart: from, oldLines: 0 }],
  evidence: `fc:${path}`,
})

const lines = (...l: string[]) => l.join('\n') + '\n'

const FILES: Record<string, string> = {
  'server/core/Cargo.toml': lines('[package]', 'name = "quest-core"', 'version = "0.1.0"'),
  'server/core/src/quest.rs': lines(
    'pub struct Ledger {', //                           1 outside the hunk
    '    id: u32,', //                                   2
    '}', //                                              3
    '', //                                               4
    'pub fn start_quest(q: &Ledger) -> bool {', //      5 hunk 5-8
    '    start_quest_inner(q)', //                       6
    '}', //                                              7
    'pub(crate) struct QuestTimer;', //                  8
    'fn caller() { start_quest(&Ledger { id: 1 }); }', // 9 outside the hunk, same file
  ),
  'server/core/src/lib.rs': lines('pub mod quest;', 'pub use quest::start_quest;'),
  'server/core/src/board.rs': lines('use crate::{', '    quest::QuestTimer,', '};', 'fn t() -> QuestTimer { QuestTimer }'),
  'server/host/src/server.rs': lines(
    'use quest_core::quest::start_quest;',
    'fn go(q: &Ledger) {',
    '    if start_quest(q) {}',
    '    // start_quest is only mentioned here',
    '    let quests = 3; request(); restart_quest();',
    '}',
  ),
  'web/src/quests.ts': lines(
    "import { x } from './x.ts'", //  1
    'export function questLog() {', // 2 hunk 2-8
    '  return 1',
    '}',
    'export class QuestBoard {', //    5
    '  refreshBoard() {', //           6
    '    return questLog()', //        7 in hunk: excluded
    '  }',
    '}',
    'export const outsideHunk = 2', // 10 outside: not a changed symbol
  ),
  'web/src/view.ts': lines(
    "import { questLog, QuestBoard } from './quests.ts'",
    "import { goneThing } from './gone.ts'",
    "import other from './questsX.ts'",
    'questLog()',
    'new QuestBoard().refreshBoard()',
    'outsideHunk',
  ),
  'web/src/gone.ts': lines('export function goneThing() {}'),
  'tools/py/questlib.py': lines('class Archive:', '    pass', '', 'def quest():', '    return 1'),
  'tools/py/user.py': lines('from questlib import quest', 'quest()', 'quests = []', 'request()', 'Archive()', '# quest()'),
  'client/scripts/player.gd': lines(
    'extends Node',
    'class_name PlayerBody',
    'signal health_changed',
    'var shield_points = 3',
    'func take_damage(amount):',
    '    var local_thing = amount',
    '    health_changed.emit()',
  ),
  'client/scripts/hud.gd': lines(
    'const P = preload("res://scripts/player.gd")',
    'func _ready():',
    '    take_damage(1)',
    '    take_damage(2)',
    '    take_damage(3)',
    '    take_damage(4)',
    '    take_damage(5)',
    '    health_changed.connect(_on)',
    '    var b: PlayerBody',
  ),
  'legacy/modQuest.bas': lines('Attribute VB_Name = "modQuest"', 'Public Function CalcReward(ByVal n As Integer) As Long', '  CalcReward = n * 2', 'End Function'),
  'legacy/forms/frmMain.frm': lines('Private Sub Form_Click()', '  x = calcreward(5)', "  ' CalcReward in a comment", 'End Sub'),
}

const CHANGED: ChangedFile[] = [
  mod('server/core/src/quest.rs', 5, 4),
  mod('web/src/quests.ts', 2, 7),
  mod('web/src/gone.ts', 1, 1, 'D'),
  mod('tools/py/questlib.py', 4, 2),
  mod('client/scripts/player.gd', 2, 5),
  mod('legacy/modQuest.bas', 2, 3),
]

describe('impactOf', () => {
  const root = tree(FILES)

  test('extracts definitions only from the changed hunk ranges, per language', async () => {
    const report = await impactOf(root, CHANGED)
    const names = new Set(report.symbols.map(s => s.name))
    for (const n of ['start_quest', 'QuestTimer', 'questLog', 'QuestBoard', 'refreshBoard', 'quest', 'PlayerBody', 'health_changed', 'take_damage', 'shield_points', 'CalcReward'])
      assert.ok(names.has(n), `missing ${n}`)
    // Outside the hunks, or locals, or a deleted file.
    for (const n of ['Ledger', 'outsideHunk', 'Archive', 'local_thing', 'goneThing']) assert.ok(!names.has(n), `unexpected ${n}`)
    const sq = report.symbols.find(s => s.name === 'start_quest')!
    assert.deepEqual([sq.kind, sq.path, sq.line, sq.evidence], ['fn', 'server/core/src/quest.rs', 5, 'fc:server/core/src/quest.rs'])
    assert.equal(report.symbols.find(s => s.name === 'CalcReward')!.kind, 'function')
    assert.equal(report.symbols.find(s => s.name === 'refreshBoard')!.kind, 'method')
  })

  test('matches whole words only and skips comments, definitions and in-hunk lines', async () => {
    const report = await impactOf(root, CHANGED)
    const quest = report.symbols.find(s => s.name === 'quest')!
    assert.deepEqual(
      quest.usedBy.map(d => `${d.path}:${d.line}`),
      ['tools/py/user.py:1', 'tools/py/user.py:2'],
    )
    const sq = report.symbols.find(s => s.name === 'start_quest')!
    const where = sq.usedBy.map(d => `${d.path}:${d.line}`)
    assert.ok(where.includes('server/host/src/server.rs:3'))
    assert.ok(where.includes('server/core/src/quest.rs:9'), 'same file, outside the hunk')
    assert.ok(!where.some(w => w.startsWith('server/core/src/quest.rs:5') || w.startsWith('server/core/src/quest.rs:6')))
    assert.ok(!where.includes('server/host/src/server.rs:4'), 'comment line')
    assert.ok(!where.includes('server/host/src/server.rs:5'), 'restart_quest is another word')
    const dep = sq.usedBy.find(d => d.path === 'server/host/src/server.rs' && d.line === 3)!
    assert.deepEqual([dep.area, dep.text], ['server/host', 'if start_quest(q) {}'])
    // Outside dependents come before those inside the change's own files.
    assert.equal(sq.usedBy.at(-1)!.path, 'server/core/src/quest.rs')
    // VB is case-insensitive; the comment line is not a use.
    const calc = report.symbols.find(s => s.name === 'CalcReward')!
    assert.deepEqual(calc.usedBy.map(d => `${d.path}:${d.line}`), ['legacy/forms/frmMain.frm:2'])
  })

  test('trims git context lines off modification hunks', async () => {
    const r = tree({
      'a/m.ts': lines('// head', 'export function contextOnly() {}', '', '', 'export function reallyChanged() {}', '', '', 'export const tail = 1'),
    })
    // One added line (5) with three lines of context on each side: new 2..8, old 2..7.
    const hunk = { newStart: 2, newLines: 7, oldStart: 2, oldLines: 6 }
    const report = await impactOf(r, [{ path: 'a/m.ts', status: 'M', hunks: [hunk], evidence: 'e' }])
    assert.deepEqual(report.symbols.map(s => s.name), ['reallyChanged'])
    const whole = await impactOf(r, [{ path: 'a/m.ts', status: 'M', hunks: [hunk], evidence: 'e' }], { contextLines: 0 })
    assert.deepEqual(whole.symbols.map(s => s.name).sort(), ['contextOnly', 'reallyChanged', 'tail'])
  })

  test('caps usedBy but keeps the true count', async () => {
    const report = await impactOf(root, CHANGED, { maxUsesPerSymbol: 2 })
    const td = report.symbols.find(s => s.name === 'take_damage')!
    assert.equal(td.usedByCount, 5)
    assert.equal(td.usedBy.length, 2)
    assert.ok(report.symbols.every(s => s.usedBy.length <= 2))
  })

  test('finds importers: TS relative imports, Rust mod/use, Python and GDScript preload', async () => {
    const report = await impactOf(root, CHANGED)
    const of = (file: string) =>
      report.importers.find(i => i.file === file)?.importedBy.map(d => `${d.path}:${d.line}`).sort() ?? []
    assert.deepEqual(of('web/src/quests.ts'), ['web/src/view.ts:1'])
    assert.deepEqual(of('server/core/src/quest.rs'), [
      'server/core/src/board.rs:1',
      'server/core/src/lib.rs:1',
      'server/core/src/lib.rs:2',
      'server/host/src/server.rs:1',
    ])
    assert.deepEqual(of('tools/py/questlib.py'), ['tools/py/user.py:1'])
    assert.deepEqual(of('client/scripts/player.gd'), ['client/scripts/hud.gd:1'])
    assert.deepEqual(of('web/src/gone.ts'), [], 'deleted files are skipped')
    assert.equal(report.importers.find(i => i.file === 'web/src/quests.ts')!.evidence, 'fc:web/src/quests.ts')
  })

  test('groups outside dependents by area, most first', async () => {
    const report = await impactOf(root, CHANGED)
    const areas = report.areas.map(a => a.area)
    assert.deepEqual(
      report.areas.map(a => a.dependents),
      [...report.areas.map(a => a.dependents)].sort((a, b) => b - a),
    )
    assert.equal(areas[0], 'client/scripts')
    const host = report.areas.find(a => a.area === 'server/host')!
    assert.ok(host.via.includes('start_quest'))
    assert.ok(host.via.includes('quest.rs'))
    // The changed files' own lines are never counted; lib.rs and board.rs are outside the change.
    const core = report.areas.find(a => a.area === 'server/core')!
    assert.ok(core.dependents >= 3)
    assert.ok(report.areas.every(a => a.via.length <= 5))
    assert.ok(!report.areas.some(a => a.area === '(root)'))
  })

  test('skips binary and oversize files', async () => {
    const r = tree({
      'a/def.ts': lines('export function questLog() {}'),
      'a/bin.ts': Buffer.concat([Buffer.from('questLog()\n'), Buffer.from([0, 1, 2])]),
      'a/big.ts': 'questLog()\n' + 'x'.repeat(600 * 1024),
      'a/use.ts': lines('questLog()'),
      '.cdb-snapshot.json': '{"questLog":1}',
    })
    const report = await impactOf(r, [mod('a/def.ts', 1, 1)])
    assert.deepEqual(report.symbols[0]!.usedBy.map(d => d.path), ['a/use.ts'])
    assert.equal(report.scanned.files, 2)
    assert.equal(report.scanned.truncated, false)
  })

  test('sets truncated when the file or byte budget runs out', async () => {
    const byFiles = await impactOf(root, CHANGED, { maxFiles: 3 })
    assert.equal(byFiles.scanned.truncated, true)
    assert.equal(byFiles.scanned.files, 3)
    const byBytes = await impactOf(root, CHANGED, { maxBytes: 300 })
    assert.equal(byBytes.scanned.truncated, true)
    assert.ok(byBytes.scanned.bytes <= 300)
  })

  test('ignores symlinks that escape root', async () => {
    const outside = tree({ 'evil.ts': lines('questLog()'), 'dir/more.ts': lines('questLog()') })
    const r = tree({ 'a/def.ts': lines('export function questLog() {}'), 'a/use.ts': lines('questLog()') })
    symlinkSync(join(outside, 'evil.ts'), join(r, 'a/link.ts'))
    symlinkSync(join(outside, 'dir'), join(r, 'a/linkdir'))
    const report = await impactOf(r, [mod('a/def.ts', 1, 1)])
    assert.deepEqual(report.symbols[0]!.usedBy.map(d => d.path), ['a/use.ts'])
  })

  test('scans ~3000 files well under 3 s', async () => {
    const files: Record<string, string> = {}
    const defs = Array.from({ length: 30 }, (_, i) => `export function sharedThing${i}(x: number) {\n  return x + ${i}\n}`)
    files['packages/lib/src/shared.ts'] = defs.join('\n') + '\n'
    for (let i = 0; i < 3000; i++) {
      const body = Array.from({ length: 60 }, (_, k) => `const v${k} = compute${k}(${i}, ${k}) // filler text for the scan`)
      if (i % 10 === 0) body.push(`sharedThing${i % 30}(${i})`, "import { sharedThing1 } from '../../../lib/src/shared.ts'")
      files[`packages/app${i % 20}/src/m${Math.floor(i / 100)}/f${i}.ts`] = body.join('\n') + '\n'
    }
    const r = tree(files)
    const started = performance.now()
    const report = await impactOf(r, [mod('packages/lib/src/shared.ts', 1, 90)])
    const ms = performance.now() - started
    assert.ok(ms < 3000, `took ${ms.toFixed(0)} ms`)
    assert.equal(report.scanned.files, 3001)
    assert.equal(report.symbols.length, 30)
    assert.equal(report.symbols.reduce((n, s) => n + s.usedByCount, 0), 300 + 300)
  })
})
