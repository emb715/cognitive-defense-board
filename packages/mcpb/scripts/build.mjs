// Bundles the MCP server into one plain-ESM file for the Claude Desktop extension: dist/server.mjs.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SDK = '@anthropic-ai/claude-agent-sdk'

// The extension's version is set twice (package.json and manifest.json); a release must bump both.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
if (pkg.version !== manifest.version) throw new Error(`manifest.json is version ${manifest.version} but package.json is ${pkg.version}: bump both`)

// Core imports the Agent SDK for model runs the MCP tools never make. Point it at a stub so the SDK
// (large, with platform binaries) is not bundled.
const noAgentSdk = {
  name: 'no-agent-sdk',
  setup(b) {
    b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: join(root, 'src/no-agent-sdk.ts') }))
  }
}

const result = await build({
  entryPoints: [join(root, 'src/server.ts')],
  outfile: join(root, 'dist/server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Claude Desktop runs Node extensions on its built-in Node (Electron 45 ships Node 24.22).
  target: 'node24',
  external: ['node:*'],
  plugins: [noAgentSdk],
  // Some bundled CommonJS dependencies call require() for built-ins; ESM output needs one in scope.
  banner: { js: "import { createRequire as __cdbRequire } from 'node:module'; const require = __cdbRequire(import.meta.url);" },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning'
})

const leaked = Object.keys(result.metafile.inputs).filter(input => input.includes(SDK))
if (leaked.length) {
  console.error(`The bundle must not contain ${SDK}:\n  ${leaked.join('\n  ')}`)
  process.exit(1)
}
const bytes = result.metafile.outputs[Object.keys(result.metafile.outputs).find(o => o.endsWith('server.mjs'))].bytes
console.log(`dist/server.mjs ${(bytes / 1024).toFixed(0)} KB, ${Object.keys(result.metafile.inputs).length} inputs, no ${SDK}`)
