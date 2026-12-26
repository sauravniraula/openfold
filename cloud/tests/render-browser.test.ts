import puppeteer from '@cloudflare/puppeteer'
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { person, type Person } from './people'

// With the real thing: the browser that `wrangler dev` uses as well, which is downloaded the first time.
let ada: Person, w: string
beforeAll(async () => { ada = await person('Ada'); w = `/api/v1/w/${ada.workspace.id}/render` })
// It would go on for a minute, and the tests with it.
afterAll(async () => { for (const s of await puppeteer.sessions(env.BROWSER!)) await (await puppeteer.connect(env.BROWSER!, s.sessionId)).close() })
const draw = (job: unknown) => ada.fetch(w, { method: 'POST', body: JSON.stringify(job) })

/** Size of a PNG, and its first pixel. */
async function png(job: object): Promise<{ size: [number, number]; pixel: number[] }> {
  const res = await draw({ kind: 'png', ...job })
  if (!res.ok) throw new Error(await res.text())
  expect([res.headers.get('content-type'), res.headers.get('content-disposition')]).toEqual(['image/png', 'attachment'])
  const data = new Uint8Array(await res.arrayBuffer()), view = new DataView(data.buffer), parts: Uint8Array<ArrayBuffer>[] = []
  for (let at = 8; at < data.length;) {
    const length = view.getUint32(at)
    if (String.fromCharCode(...data.subarray(at + 4, at + 8)) === 'IDAT') parts.push(data.slice(at + 8, at + 8 + length))
    at += length + 12
  }
  const rows = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
  // Behind the filter of the row, which changes nothing in the first pixel of the first row.
  return { size: [view.getUint32(16), view.getUint32(20)], pixel: [...rows.slice(1, data[25] === 6 ? 5 : 4)] }
}
/** Width and height of each page in points. */
async function pdf(job: object): Promise<number[][]> {
  const res = await draw({ kind: 'pdf', ...job })
  if (!res.ok) throw new Error(await res.text())
  expect(res.headers.get('content-type')).toBe('application/pdf')
  return [...Buffer.from(await res.arrayBuffer()).toString('latin1').matchAll(/MediaBox ?\[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Math.round(Number(m[1])), Math.round(Number(m[2]))])
}
const box = (height: string, colour = 'red') => `<!doctype html><body style="margin:0"><div style="height:${height};background:${colour}"></div>`

it('draws pictures as tall as the page', async () => {
  expect(await png({ html: box('1234px'), width: 300 })).toEqual({ size: [600, 2468], pixel: [255, 0, 0] })
  expect((await png({ html: box('70px'), width: 300, scale: 1 })).size).toEqual([300, 70])
  // An ordinary window is 800 high, also for a page that is taller.
  expect((await png({ html: box('100vh') + '<div style="height:50vh">', width: 100, scale: 1 })).size).toEqual([100, 1200])
  expect((await png({ html: box('10px'), width: 50, height: 40, scale: 1.5 })).size).toEqual([75, 60])
  expect((await png({ html: box('12000px'), width: 100 })).size[1]).toBe(16_000)
  expect((await png({ html: box('10px', 'none'), width: 10, transparent: true })).pixel).toEqual([0, 0, 0, 0])
  expect((await draw({ kind: 'png', html: box('17000px'), width: 100 })).status).toBe(413)
}, 60_000)

it('prints on A4 or on one page of its size', async () => {
  const long = `<!doctype html><style>@page{size:letter}</style>${'<p>word'.repeat(80)}`
  expect(await pdf({ html: long, width: 794, paged: true })).toEqual([[596, 842], [596, 842], [596, 842]])
  // The pages of a Markdown document bring their own margins.
  const sheet = '<section style="box-sizing:border-box;width:210mm;height:296.9mm;overflow:hidden;break-after:page">x</section>'
  expect(await pdf({ html: `<!doctype html><style>body{margin:0}@page{size:A4;margin:0}section:last-child{break-after:auto!important}</style>${sheet}${sheet}`, width: 794, paged: true })).toHaveLength(2)
  expect(await pdf({ html: box('3000px'), width: 400 })).toEqual([[300, 2250]])
  expect(await pdf({ html: box('10px'), width: 400, height: 200 })).toEqual([[300, 150]])
}, 60_000)

it('keeps the page in its place', async () => {
  const throws = (what: string) => `(() => { try { ${what}; return false } catch { return true } })()`
  const { pixel } = await png({ width: 1, height: 1, scale: 1, html: `<!doctype html><body><script>
    location = 'https://example.com/'
    alert(1)
    const closed = new Promise((r) => { new WebSocket('ws://127.0.0.1:9').onerror = () => r(true) })
    const inside = fetch('http://169.254.169.254/').then(() => false, () => true)
    Promise.all([closed, inside]).then((all) => {
      if (all.every(Boolean) && origin === 'null' && ${throws('document.cookie')} && ${throws('localStorage')} && open('https://example.com/') === null) document.body.style.background = 'lime'
    })
  </script>` })
  expect(pixel).toEqual([0, 255, 0])
}, 60_000)

it('gives up on a script without an end, and goes on with the next page', async () => {
  const res = await draw({ kind: 'png', html: '<script>for(;;);</script>', width: 100 })
  expect([res.status, await res.text()]).toEqual([400, expect.stringContaining('stopped responding')])
  expect((await png({ html: box('10px'), width: 10 })).size).toEqual([20, 20])
}, 90_000)
