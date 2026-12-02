#!/usr/bin/env node
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [command, ...args] = process.argv.slice(2)

const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}

switch (command) {
  // Each command loads only its own modules: `cdb mcp` never needs the HTTP server or the model runner.
  case 'serve': {
    const [{ createHttpServer }, { AgentSdkRunner }, { BoardStore }] = await Promise.all([
      import('./http.ts'),
      import('./model.ts'),
      import('./store.ts')
    ])
    const port = Number(flag('port') ?? process.env.CDB_PORT ?? 4319)
    process.env.CDB_PORT = String(port)
    const { server } = createHttpServer({
      store: new BoardStore(),
      runner: new AgentSdkRunner(),
      port,
      webDir: flag('web') ?? join(here, '../../web/dist')
    })
    server.listen(port, '127.0.0.1', () => console.log(`Cognitive Defense Board on http://127.0.0.1:${port}`))
    break
  }
  case 'mcp': {
    // stdout belongs to the protocol: nothing else may print there.
    const { runMcp } = await import('./mcp.ts')
    await runMcp()
    break
  }
  default:
    console.error('usage: cdb serve [--port 4319] [--web <dir>] | cdb mcp')
    process.exit(command ? 1 : 0)
}
