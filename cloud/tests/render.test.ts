import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { mayLoad, readJob, scaleFor } from '../src/render'
import { APP, join, person, type Person } from './people'

let ada: Person, w: string
beforeAll(async () => { ada = await person('Ada'); w = `/api/v1/w/${ada.workspace.id}/render` })
const draw = (job: unknown, who = ada) => who.fetch(w, { method: 'POST', body: JSON.stringify(job) })
const code = async (res: Response) => (await res.json<{ error: { code: string } }>()).error.code

it('checks what is asked for', async () => {
  const good = { kind: 'png', html: 'x', width: 100 }
  expect(readJob({ ...good, extra: 1 })).toEqual({ ...good, height: undefined, scale: undefined, transparent: false })
  expect(readJob({ kind: 'pdf', html: '', width: 595.3, height: 19_200, paged: true })).toEqual({ kind: 'pdf', html: '', width: 595.3, height: 19_200, paged: true })
  for (const bad of [{ kind: 'svg' }, { html: 1 }, { width: 0 }, { width: '5' }, { width: 16_001 }, { height: -1 }, { height: 16_001 }, { height: null }, { scale: 0 }, { scale: 'x' }]) expect(await code(await draw({ ...good, ...bad })), JSON.stringify(bad)).toBe('bad-request')
  // Large pictures are scaled down, never cut off.
  expect([scaleFor(100, 100), scaleFor(100, 100, 50), scaleFor(1000, 16_000), scaleFor(10_000, 10_000), scaleFor(200, 32_00, 1.5)]).toEqual([2, 8, 1, 1, 1.5])
})

it('loads only what is on the public internet, and previews', () => {
  for (const url of ['https://example.com/a.png', 'http://93.184.216.34/', 'https://[2606:4700::1111]/', 'data:text/css,x', 'blob:null/x', 'about:srcdoc', `${APP}/preview/token/a.png`]) expect(mayLoad(url, APP), url).toBe(true)
  for (const url of [
    'file:///etc/passwd', 'ftp://example.com/', 'chrome://version', 'about:config', 'nonsense', `${APP}/api/v1/me`, `${APP}/`, 'http://app.test/preview/x', 'https://app.test:8443/',
    'http://localhost/', 'http://a.localhost/', 'http://LOCALHOST./', 'http://127.0.0.1/', 'http://0x7f.1/', 'http://2130706433/', 'http://0/', 'http://10.1.2.3/', 'http://172.31.0.1/', 'http://192.168.1.1/', 'http://169.254.169.254/latest', 'http://100.64.0.1/', 'http://224.0.0.1/',
    'http://[::1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://[64:ff9b::7f00:1]/', 'http://[2002:7f00:1::]/', 'http://[2001::1]/', 'http://router/', 'http://printer.local/', 'http://x.internal/'
  ]) expect(mayLoad(url, APP), url).toBe(false)
  expect(mayLoad('http://localhost:8787/preview/x/a.png', 'http://localhost:8787')).toBe(true)
  expect(mayLoad('http://localhost:9229/', 'http://localhost:8787')).toBe(false)
})

it('is for members, viewers too, and not for ever more pages', async () => {
  const [eve, vera] = await Promise.all([person('Eve'), person('Vera')]), job = { kind: 'png', html: 'x', width: 10, height: 10 }
  await join(ada, vera, 'viewer')
  expect(await code(await draw(job, eve))).toBe('not-found')
  // A bad job, so that nothing is drawn: a viewer gets as far as anyone.
  expect(await code(await draw({ ...job, width: -1 }, vera))).toBe('bad-request')
  const minute = Math.floor(Date.now() / 60_000)
  await env.DB.batch([minute, minute + 1].map((m) => env.DB.prepare('INSERT INTO render_count (user, minute, n) VALUES (?, ?, 30) ON CONFLICT (user) DO UPDATE SET minute = excluded.minute').bind(vera.user.id, m)))
  const { results } = await env.DB.prepare('SELECT minute, n FROM render_count WHERE user = ?').bind(vera.user.id).all()
  expect(results).toEqual([{ minute: minute + 1, n: 30 }])
  await env.DB.prepare('UPDATE render_count SET minute = ? WHERE user = ?').bind(Math.floor(Date.now() / 60_000), vera.user.id).run()
  expect(await code(await draw(job, vera))).toBe('too-many')
})
