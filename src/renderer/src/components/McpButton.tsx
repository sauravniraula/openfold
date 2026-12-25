export type McpState = 'on' | 'off' | 'error'

const WORDS: Record<McpState, string> = { on: 'on', off: 'off', error: 'not running, needs attention' }

/** Opens MCP settings and always shows whether the server runs. The mark differs in shape as well as colour. */
export function McpButton({ state, onOpen }: { state: McpState; onOpen: () => void }) {
  const label = `MCP server: ${WORDS[state]}`
  return (
    <button className="mcp-button" data-state={state} aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onOpen}>
      <span className="status-mark" data-state={state} aria-hidden="true" />MCP
    </button>
  )
}
