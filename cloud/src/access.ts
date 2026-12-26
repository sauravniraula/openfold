import type { Context, MiddlewareHandler } from 'hono'
import { canEdit, canManage, type Role } from '../../src/shared/cloud'
import { authFor, credentials } from './auth'
import type { App, Env } from './env'
import { fail } from './http'

/** Whether a request comes from the page itself. For the WebSocket, and for everything a cookie could change. */
export const sameOrigin = (c: Context<App>): boolean => c.req.header('origin') === c.env.APP_URL

/** Lets in whoever is signed in, with the cookie of the browser or the bearer token of the desktop app, and sets `session`. */
export const requireSession: MiddlewareHandler<App> = async (c, next) => {
  const { bearer, headers } = credentials(c.req.raw)
  if (!bearer && c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(c)) throw fail('forbidden', 'This request did not come from Openpleat.')
  const auth = await authFor(c.env)
  // Reading a session also makes it last longer. The answer to a WebSocket cannot carry the new cookie, so there it is only read.
  const { response: found, headers: set } = await auth.api.getSession({ headers, returnHeaders: true, query: { disableRefresh: c.req.header('upgrade') !== undefined } })
  if (!found) throw fail('signed-out', 'Sign in to continue.')
  const { id, name, email, image } = found.user
  c.set('session', { id: found.session.id, user: { id, name, email, image: image ?? null } })
  await next()
  if (!bearer) for (const cookie of set.getSetCookie()) c.header('set-cookie', cookie, { append: true })
}

/** Asks the database every time, so that a removed person is out at once. */
export async function roleIn(env: Env, user: string, workspace: string): Promise<Role | null> {
  return env.DB.prepare('SELECT role FROM member WHERE organizationId = ? AND userId = ?').bind(workspace, user).first<Role>('role')
}

/** The workspace `:ws` of the route and the role in it. Someone who is not a member learns nothing, not even that it exists. */
export async function member(c: Context<App>, needs: 'read' | 'edit' | 'manage' = 'read'): Promise<{ workspace: string; role: Role }> {
  const workspace = c.req.param('ws')
  const role = workspace ? await roleIn(c.env, c.var.session.user.id, workspace) : null
  if (!workspace || !role) throw fail('not-found', 'There is no such workspace, or you are not in it.')
  if (needs === 'edit' && !canEdit(role)) throw fail('forbidden', 'You can only view this workspace.')
  if (needs === 'manage' && !canManage(role)) throw fail('forbidden', 'Only owners and admins can do this.')
  return { workspace, role }
}
