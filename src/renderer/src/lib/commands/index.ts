import { canEdit, type McpToolInfo } from '../../../../shared/cloud'
import { useDocs } from '../docs'
import { useLive } from '../live'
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

/** The tools of the web version. The server lists them also while no page is open, from cloud/src/tools.json, which `npm run tools` writes. */
export const webTools = (): McpToolInfo[] => commands.flatMap(({ name, description, inputSchema, readOnly, look, web }) => (web === false ? [] : [{ name, description, inputSchema, ...web, readOnly: !!readOnly, look: !!look }]))

/** Refuses what the person cannot do either. A board that is only viewed leaves changes out without a word, and the caller would take them as made. */
function checkAccess(c: Command, args: { document?: string; to_document?: string }) {
  const { web } = window.api
  if (!web || c.look) return
  if (!canEdit(web.workspace.role)) throw new Error(`The person can only view "${web.workspace.name}", so ${c.name} does not work here. Commands that only read or show something do.`)
  if (c.keeps || !c.inputSchema.properties?.document) return
  const { docs, active } = useDocs.getState(), d = docs.find((x) => x.id === (args.to_document ?? args.document ?? active)), live = d && useLive.getState()[d.id]
  if (live && !live.canEdit) throw new Error(`"${d.name}" cannot be changed now, because the person ${live.state === 'signed-out' ? 'has been signed out. They can sign in again in the browser tab' : 'can only view it'}.`)
}

export async function runCommand(name: string, args: unknown): Promise<unknown> {
  const c = byName.get(name)
  if (!c || (window.api.web && c.web === false)) throw new Error(`There is no command named "${name}".`)
  checkAccess(c, args ?? {})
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
