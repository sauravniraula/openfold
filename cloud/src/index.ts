import { Hono } from 'hono'
import { requireSession } from './access'
import { accounts, authHandler, config } from './accounts'
import type { App, Env } from './env'
import { files } from './files'
import { fonts } from './fonts'
import { fail, onError } from './http'
import { live } from './live'
import { mcp, tabs } from './mcp'
import { approvals, oauth } from './oauth'
import { preview, previews } from './previews'
import { purge } from './purge'
import { render } from './render'
import { shared, sharedPages, shares } from './shares'

export { Hub } from './hub'
export { Room } from './room'

const app = new Hono<App>()
app.onError(onError)

app.all('/api/auth/*', authHandler)
app.get('/api/v1/config', config)
// Serves untrusted HTML. The link itself is the permission, because a sandboxed page sends no cookies.
app.route('/preview', preview)
// For anyone who has the link of a shared document, so these come before the session is asked for.
app.route('/shared', sharedPages)
app.route('/api/v1/shared', shared)
// For AI apps, which have tokens of their own. See docs/cloud/MCP.md.
app.route('/', oauth)
app.route('/', mcp)

const v1 = new Hono<App>()
v1.use('*', requireSession)
for (const part of [accounts, files, live, previews, render, fonts, shares, approvals, tabs]) v1.route('/', part)
app.route('/api/v1', v1)

app.all('/api/*', () => { throw fail('not-found', 'There is nothing here.') })
// After a deploy, an old page can ask for a file that is gone. The page itself, kept for a year under that name, would break it.
app.get('/assets/*', async (c) => {
  const found = await c.env.ASSETS.fetch(c.req.raw)
  return found.headers.get('content-type')?.startsWith('text/html') ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } }) : found
})
// Here a person lets an AI app in with one click, so no other site may show this page inside its own.
app.get('/connect', async (c) => {
  const page = await c.env.ASSETS.fetch(c.req.raw), res = new Response(page.body, page)
  // `frame-ancestors` is in the policy of all pages, public-web/_headers. This is for browsers that only know the older way.
  res.headers.set('x-frame-options', 'DENY')
  return res
})
app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(purge(env))
} satisfies ExportedHandler<Env>
