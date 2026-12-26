import { boardCommands } from './board'
import { documentCommands } from './documents'
import { fileCommands } from './files'
import { fontCommands } from './fonts'
import { guideCommands } from './guide'
import { pageCommands } from './pages'
import type { Command } from './schema'
import { shapeCommands } from './shapes'
import { syncCommands } from './sync'

export type { Command } from './schema'

/** Everything a person can do in the app, for callers that cannot see the screen. */
export const commands: Command[] = [...guideCommands, ...documentCommands, ...boardCommands, ...pageCommands, ...shapeCommands, ...fontCommands, ...fileCommands, ...syncCommands]

const byName = new Map(commands.map((c) => [c.name, c]))
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function runCommand(name: string, args: unknown): Promise<unknown> {
  const c = byName.get(name)
  if (!c) throw new Error(`There is no command named "${name}".`)
  return c.run((args ?? {}) as never)
}

/** Offers the commands to the MCP server and answers its calls. Returns a function that stops answering. */
export function startMcpBridge(): () => void {
  const { api } = window
  const off = api.onMcpCall(async ({ id, name, args }) => {
    let reply: { id: number; result?: unknown; error?: string }
    try { reply = { id, result: await runCommand(name, args) } } catch (e) { reply = { id, error: message(e) } }
    // A reply that cannot be delivered would leave the caller waiting, so it hears why instead.
    try { await api.mcpReply(reply) } catch (e) { await api.mcpReply({ id, error: `The result could not be sent: ${message(e)}` }).catch(() => {}) }
  })
  // Listening starts first, so no call can arrive unheard.
  void Promise.resolve(api.mcpRegister(commands.map(({ name, description, inputSchema, readOnly }) => ({ name, description, inputSchema, readOnly: !!readOnly }))))
    .catch((e: unknown) => console.error('Could not offer commands to the MCP server', e))
  return off
}
