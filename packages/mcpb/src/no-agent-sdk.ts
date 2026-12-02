/**
 * Stands in for @anthropic-ai/claude-agent-sdk inside the Desktop extension bundle. The MCP tools
 * never call a model (the chat does the thinking), so the SDK and its platform binaries stay out
 * of the .mcpb. If a model run is ever reached from the extension, it fails with this message
 * instead of a missing-module crash.
 */
export function query(): never {
  throw new Error('Model runs are not part of the Claude Desktop extension. Use `cdb serve` for board features that call Claude.')
}
