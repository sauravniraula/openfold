import type { Context, MiddlewareHandler } from 'hono'
import { getSignedCookie } from 'hono/cookie'
import { canEdit, canManage, type Role } from '../../src/shared/cloud'
import { authFor, credentials, SESSION } from './auth'
import type { App, Env, Session } from './env'
import { fail } from './http'

/** Whether a request comes from the page itself. For the WebSocket, and for everything a cookie could change. */
export const sameOrigin = (c: Context<App>): boolean => c.req.header('origin') === c.env.APP_URL

/**
 * The session of a request without Better Auth, whose start alone takes several times the 10 ms of CPU time that a request has
 * on the free plan. Only says who someone is when all is as usual. Null means that Better Auth has to look: at tokens of another
 * form, at sessions that have ended, and at those that are due to be made longer.
 */
async function known(c: Context<App>, bearer: boolean, refresh: boolean): Promise<Session | null> {
  const { env } = c, name = `${env.APP_URL.startsWith('https://') ? '__Secure-' : ''}better-auth.session_token`
  const token = bearer ? /^bearer\s+([\w-]+)\s*$/i.exec(c.req.header('authorization')!)?.[1] : await getSignedCookie(c, env.AUTH_SECRET, name)
  if (!token) return null
  const s = await env.DB.prepare('SELECT s.id AS session, s.expiresAt, u.id, u.name, u.email, u.image FROM session s JOIN "user" u ON u.id = s.userId WHERE s.token = ?')
    .bind(token).first<{ session: string; expiresAt: string; id: string; name: string; email: string; image: string | null }>()
  const left = s ? new Date(s.expiresAt).getTime() - Date.now() : 0
  // Written so that a date that cannot be read counts as ended.
  if (!s || !(left > (refresh ? (SESSION.expiresIn - SESSION.updateAge) * 1000 : 0))) return null
  return { id: s.session, user: { id: s.id, name: s.name, email: s.email, image: s.image } }
}

/** Lets in whoever is signed in, with the cookie of the browser or the bearer token of the desktop app, and sets `session`. */
export const requireSession: MiddlewareHandler<App> = async (c, next) => {
  const { bearer, headers } = credentials(c.req.raw)
  if (!bearer && c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(c)) throw fail('forbidden', 'This request did not come from Openpleat.')
  if (!bearer && !headers.has('cookie')) throw fail('signed-out', 'Sign in to continue.')
  const upgrade = c.req.header('upgrade') !== undefined, session = await known(c, bearer, !upgrade)
  if (session) { c.set('session', session); return next() }
  const auth = await authFor(c.env)
  // Reading a session also makes it last longer. The answer to a WebSocket cannot carry the new cookie, so there it is only read.
  const { response: found, headers: set } = await auth.api.getSession({ headers, returnHeaders: true, query: { disableRefresh: upgrade } })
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
