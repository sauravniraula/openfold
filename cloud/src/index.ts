import { Hono } from 'hono'
import { requireSession } from './access'
import { accounts, authHandler, config } from './accounts'
import type { App, Env } from './env'
import { files } from './files'
import { fonts } from './fonts'
import { fail, onError } from './http'
import { live } from './live'
import { preview, previews } from './previews'
import { purge } from './purge'
import { render } from './render'
import { shared, sharedPages, shares } from './shares'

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

const v1 = new Hono<App>()
v1.use('*', requireSession)
for (const part of [accounts, files, live, previews, render, fonts, shares]) v1.route('/', part)
app.route('/api/v1', v1)

app.all('/api/*', () => { throw fail('not-found', 'There is nothing here.') })
// After a deploy, an old page can ask for a file that is gone. The page itself, kept for a year under that name, would break it.
app.get('/assets/*', async (c) => {
  const found = await c.env.ASSETS.fetch(c.req.raw)
  return found.headers.get('content-type')?.startsWith('text/html') ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } }) : found
})
app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(purge(env))
} satisfies ExportedHandler<Env>
