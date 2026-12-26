import { Hono, type Handler } from 'hono'
import type { CloudConfig, CloudWorkspace, Me } from '../../src/shared/cloud'
import { authFor, credentials, ensureWorkspace, hasPasswords, MAX_WORKSPACES } from './auth'
import type { App, Env } from './env'
import { canMail } from './mail'

export const accounts = new Hono<App>()

const workspacesOf = async (env: Env, user: string) => (await env.DB.prepare(
  'SELECT o.id, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY m.createdAt, o.id LIMIT ?'
).bind(user, MAX_WORKSPACES).all<CloudWorkspace>()).results

accounts.get('/me', async (c) => {
  const { user } = c.var.session
  let workspaces = await workspacesOf(c.env, user.id)
  // Everyone has a workspace. This one is missing when making it failed on sign-up, or after leaving the last one.
  if (!workspaces.length) {
    await ensureWorkspace(c.env, user)
    workspaces = await workspacesOf(c.env, user.id)
  }
  c.header('cache-control', 'no-store')
  return c.json({ user, workspaces } satisfies Me)
})

/** Everything below /api/auth: Better Auth checks the Origin and the session itself. */
export const authHandler: Handler<App> = async (c) => {
  const auth = await authFor(c.env)
  return auth.handler(new Request(c.req.raw, { headers: credentials(c.req.raw).headers }))
}

export const config: Handler<App> = (c) =>
  c.json({ google: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET), password: hasPasswords(c.env), email: canMail(c.env) } satisfies CloudConfig)
