// Starts the bundled server over stdio against a throwaway data folder, lists its tools, and checks
// them against manifest.json. Usage: node scripts/smoke.mjs [node binary]
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
const home = mkdtempSync(join(tmpdir(), 'cdb-mcpb-smoke-'))
const node = process.argv[2] ?? process.execPath

const transport = new StdioClientTransport({
  command: node,
  args: [join(root, 'dist/server.mjs')],
  env: { ...process.env, CDB_HOME: home },
  stderr: 'pipe'
})
let stderr = ''
transport.stderr?.on('data', chunk => (stderr += chunk))
const client = new Client({ name: 'cdb-mcpb-smoke', version: '0.0.0' })

try {
  await client.connect(transport)
  const { tools } = await client.listTools()
  const names = tools.map(t => t.name).sort()
  const listed = manifest.tools.map(t => t.name).sort()
  const boards = await client.callTool({ name: 'board_list', arguments: {} })
  console.log(`node ${node}`)
  console.log(`server ${JSON.stringify(client.getServerVersion())}`)
  console.log(`tools/list: ${names.length} tools`)
  console.log(`  ${names.join('\n  ')}`)
  console.log(`board_list: ${boards.isError ? 'error' : 'ok'}`)
  const missing = names.filter(n => !listed.includes(n))
  const extra = listed.filter(n => !names.includes(n))
  if (missing.length || extra.length) throw new Error(`manifest.json tools differ: missing ${missing}, extra ${extra}`)
  if (names.length !== 17) throw new Error(`expected 17 tools, got ${names.length}`)
  if (boards.isError) throw new Error('board_list failed')
  console.log('OK')
} catch (error) {
  console.error(stderr)
  console.error(error)
  process.exitCode = 1
} finally {
  await client.close()
  rmSync(home, { recursive: true, force: true })
}
