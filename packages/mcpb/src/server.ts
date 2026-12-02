/**
 * Entry point of the Claude Desktop extension: the board's MCP server over stdio, nothing else.
 * esbuild bundles this file and the core it imports into dist/server.mjs. stdout belongs to the
 * protocol, so this file never prints there.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { runMcp } from '../../core/src/mcp.ts'

// The data folder: the same one `cdb serve` uses (~/.cognitive-defense) unless the person picked
// another in the extension's settings. A setting that was left empty may arrive as an unexpanded
// placeholder or a bare "~"; both mean "use the default".
const picked = process.env.CDB_HOME?.trim() ?? ''
if (!picked || picked.includes('${')) delete process.env.CDB_HOME
else if (picked === '~' || picked.startsWith('~/')) process.env.CDB_HOME = join(homedir(), picked.slice(1))

// Apps opened from the Dock get a short PATH, so collecting evidence would not find git or gh from
// Homebrew. Add the usual install folders after whatever is already there; nothing is shadowed.
const path = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']) {
  if (!path.includes(dir) && existsSync(dir)) path.push(dir)
}
process.env.PATH = path.join(delimiter)

await runMcp()
