import { Hono } from 'hono'
import { member, sameOrigin } from './access'
import { credentials } from './auth'
import type { App } from './env'
import { fail } from './http'
import { FACTS, type Facts } from './room'
import { fileOf } from './store'

export const live = new Hono<App>()

live.get('/w/:ws/files/:id/live', async (c) => {
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') throw fail('bad-request', 'This is only for live editing.')
  // A page of someone else can open a WebSocket with the cookie of a visitor, and would be able to read the answers.
  if (!credentials(c.req.raw).bearer && !sameOrigin(c)) throw fail('forbidden', 'This request did not come from Openpleat.')
  const { workspace } = await member(c), file = await fileOf(c.env, workspace, c.req.param('id'))
  if (!file) throw fail('not-found', 'This file no longer exists.')
  if (file.kind !== 'canvas' && file.kind !== 'markdown' && file.kind !== 'html') throw fail('bad-request', 'Only documents can be edited live.')
  const { user, id: session } = c.var.session
  // Everyone in the room gets these with each movement of the pointer. A picture can also be a whole data URL.
  const peer = { id: user.id, name: user.name.slice(0, 200), image: user.image && user.image.length <= 1000 ? user.image : null }
  // Only what is made here goes on. Whatever else the client sent, the session among it, stays behind.
  return c.env.ROOM.get(c.env.ROOM.idFromName(file.id)).fetch('https://room/', { headers: { upgrade: 'websocket', [FACTS]: encodeURIComponent(JSON.stringify({ file, peer, session } satisfies Facts)) } })
})
