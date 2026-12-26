import puppeteer, { type Browser, type HTTPRequest, type Page } from '@cloudflare/puppeteer'
import { waitUntil } from 'cloudflare:workers'
import { Hono } from 'hono'
import { MAX_DOCUMENT } from '../../src/shared/cloud'
import { member } from './access'
import type { App, Env } from './env'
import { readJson, SAFE } from './files'
import { fail } from './http'

/** Untrusted HTML to PNG and PDF with Browser Rendering: src-tauri/src/html_render.rs, for the web. */

export type RenderJob =
  | { kind: 'png'; html: string; width: number; height?: number; scale?: number; transparent?: boolean }
  | { kind: 'pdf'; html: string; width: number; height?: number; paged?: boolean }

/** How long a page may take to load. Whatever has arrived by then is drawn, so one dead image host does not fail the export. */
const LOAD = 10_000
/** And all of it together. */
const TOTAL = 30_000
/** Viewport height for pages whose height is measured, so `100vh` means an ordinary window. */
const VIEWPORT = 800
/** Chrome draws nothing beyond 16384. Larger pictures are scaled down, never cut off. */
const MAX_SIDE = 16_000, MAX_PIXELS = 100_000_000
/** The longest side of a PDF page that readers accept: 200 inches. */
const MAX_PAGE = 19_200
const PER_MINUTE = 30

/** The three scripts of html_render.rs, where they are explained: waiting for the page to settle, and measuring it. */
const SETTLE = `(async () => {
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const e of document.querySelectorAll('img[loading],iframe[loading]')) e.loading = 'eager';
const image = (i) => i.complete ? i.decode().catch(() => {}) : new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r) });
await Promise.race([Promise.all([document.fonts.ready, ...[...document.images].map(image)]), sleep(5000)]);
await sleep(150);
for (const a of document.getAnimations()) if (a.timeline instanceof DocumentTimeline) try { a.finish() } catch {}
await sleep(50);
})()`
const MEASURE = `(() => {
const root = document.scrollingElement || document.documentElement;
if (root.scrollHeight > innerHeight) return root.scrollHeight;
const body = document.body, quirks = document.compatMode === 'BackCompat';
let bottom = 0;
const add = (e, extra = 0) => { const r = e.getBoundingClientRect(); if (r.width && r.height) bottom = Math.max(bottom, r.bottom + scrollY + extra) };
if (!quirks) add(document.documentElement);
if (body) {
  const s = getComputedStyle(body), space = (parseFloat(s.marginBottom) || 0) + (parseFloat(s.paddingBottom) || 0);
  if (!quirks || parseFloat(s.minHeight) > 0) add(body);
  for (const e of body.querySelectorAll('*')) add(e, quirks && e.parentElement === body ? space : 0);
  const text = document.createRange();
  text.selectNodeContents(body);
  add(text, quirks ? space : 0);
}
return Math.max(1, Math.ceil(bottom));
})()`

export function readJob(job: Record<string, unknown>): RenderJob {
  const { kind, html, width, height, scale, transparent, paged } = job
  if ((kind !== 'png' && kind !== 'pdf') || typeof html !== 'string') throw fail('bad-request', 'This request could not be read.')
  if (html.length > MAX_DOCUMENT) throw fail('too-large', 'This page is too large to export.')
  const max = kind === 'pdf' ? MAX_PAGE : MAX_SIDE, ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max
  if (!ok(width) || (height !== undefined && !ok(height))) throw fail('bad-request', 'This page size cannot be exported.')
  if (kind === 'pdf') return { kind, html, width, height, paged: paged === true }
  if (scale !== undefined && !(typeof scale === 'number' && Number.isFinite(scale) && scale > 0)) throw fail('bad-request', 'This image scale cannot be exported.')
  return { kind, html, width, height, scale, transparent: transparent === true }
}
/** Image pixels per CSS pixel, as many as were asked for and are possible. */
export const scaleFor = (width: number, height: number, wanted = 2) => Math.min(wanted, 8, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height)))

/** Where the page itself seems to be. Nobody answers there: `guard` does. */
const HERE = 'https://page.invalid/'
/**
 * The page gets an opaque origin as in a preview, and opens no windows, because requests of another window would not come
 * by `guard`. The same goes for WebSockets and workers.
 */
const POLICY = "sandbox allow-scripts allow-forms; default-src http: https: data: blob: 'unsafe-inline' 'unsafe-eval'; worker-src 'none'"

/** Whether a page may load an address: only what is on the public internet, and of our own server only previews, which need no session. */
export function mayLoad(address: string, app: string): boolean {
  const url = URL.parse(address)
  if (!url) return false
  if (url.protocol === 'data:' || url.protocol === 'blob:' || url.href === 'about:blank' || url.href === 'about:srcdoc') return true
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const own = new URL(app)
  if (url.origin === own.origin) return url.pathname.startsWith('/preview/')
  // `URL` has already turned other spellings of an address, such as 0x7f.1, into the usual one.
  const host = url.hostname.replace(/\.$/, '')
  if (host === own.hostname) return false
  if (host.startsWith('[')) {
    // Of IPv6 only 2000::/3 is public. In there, 2001:0::/32 and 2002::/16 wrap IPv4 addresses.
    const [first, second] = host.slice(1, -1).split(':'), n = parseInt(first || '0', 16)
    return n >= 0x2000 && n < 0x4000 && n !== 0x2002 && !(n === 0x2001 && parseInt(second || '0', 16) === 0)
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b, c] = host.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || (b === 0 && c === 0))) || (a === 198 && (b === 18 || b === 19)))
  }
  // Names without a dot, and these endings, only mean something inside a network.
  return host.includes('.') && !/\.(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(host)
}

/** Answers for the page itself and decides about everything it loads. */
async function guard(page: Page, html: string, app: string): Promise<void> {
  let served = false
  await page.setRequestInterception(true)
  const decide = async (request: HTTPRequest) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      // The document may load frames, but may not replace itself with another page.
      // With any other reason than this one an error page would take its place.
      if (served || request.url() !== HERE) return request.abort('aborted')
      served = true
      return request.respond({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': POLICY }, body: html })
    }
    return mayLoad(request.url(), app) ? request.continue() : request.abort('blockedbyclient')
  }
  // A request of a page that was closed meanwhile cannot be answered any more.
  page.on('request', (request) => { void decide(request).catch(() => {}) })
  page.on('dialog', (dialog) => { dialog.dismiss().catch(() => {}) })
}

/** A browser that is running and that nobody uses, or a new one. */
async function browserFor(binding: NonNullable<Env['BROWSER']>): Promise<Browser> {
  const free = (await puppeteer.sessions(binding).catch(() => [])).filter((s) => !s.connectionId)
  // Any of them, so that two requests at once do not both want the first.
  const pick = free[Math.floor(Math.random() * free.length)]
  if (pick) {
    try {
      const browser = await puppeteer.connect(binding, pick.sessionId)
      // What a request left behind that was cut off. A browser has one user at a time.
      await Promise.all(browser.browserContexts().filter((x) => x !== browser.defaultBrowserContext()).map((x) => x.close()))
      return browser
    } catch { /* Someone was faster, or it has just ended. */ }
  }
  return puppeteer.launch(binding, { keep_alive: 60_000 }).catch((e: unknown) => {
    console.error('No browser', e)
    throw fail('unavailable', 'Too many pages are being exported at the moment. Try again in a minute.')
  })
}

async function draw(page: Page, job: RenderJob): Promise<Uint8Array> {
  const width = Math.ceil(job.width)
  // Exports look the same in every theme.
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
  const view = (scale: number) => page.setViewport({ width, height: Math.ceil(job.height ?? VIEWPORT), deviceScaleFactor: scale })
  await view(job.kind === 'png' ? scaleFor(job.width, job.height ?? VIEWPORT, job.scale) : 1)
  await page.goto(HERE, { waitUntil: 'load', timeout: LOAD }).catch(async (e: Error) => {
    if (e.name !== 'TimeoutError') throw e
    await (await page.createCDPSession()).send('Page.stopLoading')
  })
  await page.evaluate(SETTLE)
  if (job.kind === 'pdf' && job.paged) {
    // A4 with margins of 40 points on every side, as in the app.
    const margin = `${40 / 72}in`
    return page.pdf({ format: 'a4', printBackground: true, margin: { top: margin, bottom: margin, left: margin, right: margin }, timeout: TOTAL })
  }
  const height = job.height ?? await page.evaluate(MEASURE)
  // The number comes from a page that can say anything.
  if (typeof height !== 'number' || !(height > 0)) throw fail('bad-request', 'The page could not be measured.')
  if (height > (job.kind === 'pdf' ? MAX_PAGE : MAX_SIDE)) throw fail('too-large', 'This page is too long to export as one piece.')
  if (job.kind === 'pdf') {
    // One page of what is on the screen, without the styles for paper.
    await page.emulateMediaType('screen')
    return page.pdf({ width: `${width}px`, height: `${Math.ceil(height)}px`, printBackground: true, margin: { top: 0, bottom: 0, left: 0, right: 0 }, pageRanges: '1', timeout: TOTAL })
  }
  // A long page may need a smaller scale than was expected.
  if (job.height === undefined && height > VIEWPORT) await view(scaleFor(job.width, height, job.scale))
  return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: job.width, height }, captureBeyondViewport: true, omitBackground: job.transparent })
}

async function run(env: Env, job: RenderJob): Promise<Uint8Array> {
  if (!env.BROWSER) throw fail('unavailable', 'This server cannot export to PDF or draw HTML pages.')
  let stop: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { stop = setTimeout(() => reject(fail('bad-request', 'The page stopped responding. A script in it may never finish.')), TOTAL) })
  late.catch(() => {})
  const opening = browserFor(env.BROWSER)
  let browser: Browser | undefined, stuck = true
  try {
    browser = await Promise.race([opening, late])
    // A context of its own, without anything of the page before it. It never sees a cookie either.
    const context = await Promise.race([browser.createBrowserContext(), late]), page = await Promise.race([context.newPage(), late])
    await guard(page, job.html, env.APP_URL)
    const bytes = await Promise.race([draw(page, job), late])
    await Promise.race([context.close(), late])
    stuck = false
    return bytes
  } catch (e) {
    if (e instanceof Error && 'getResponse' in e) throw e
    console.error('A page could not be drawn', e)
    throw fail('unavailable', 'The page could not be drawn. Try again in a moment.')
  } finally {
    clearTimeout(stop)
    // Whatever went wrong, the next person does not get this browser. It would also keep computing.
    const end = (b: Browser) => (stuck ? b.close() : b.disconnect()), ended = (browser ? end(browser) : opening.then(end)).catch(() => {})
    // A browser that hangs can take long to end, and the answer does not wait for that.
    if (stuck) waitUntil(ended); else await ended
  }
}

export const render = new Hono<App>()
render.post('/w/:ws/render', async (c) => {
  // Viewers may export what they can read.
  await member(c)
  const job = readJob(await readJson(c, MAX_DOCUMENT * 1.25)), minute = Math.floor(Date.now() / 60_000)
  const n = await c.env.DB.prepare(`INSERT INTO render_count (user, minute, n) VALUES (?1, ?2, 1)
    ON CONFLICT (user) DO UPDATE SET n = iif(minute = ?2, n + 1, 1), minute = ?2 RETURNING n`).bind(c.var.session.user.id, minute).first<number>('n')
  if (n! > PER_MINUTE) throw fail('too-many', 'That were many exports at once. Wait a minute, then try again.')
  const bytes = await run(c.env, job)
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { ...SAFE, 'content-type': job.kind === 'png' ? 'image/png' : 'application/pdf', 'cache-control': 'no-store' })
})
