import { expect, test as base, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { CloudFile, Role, Share, SharedDocument } from '../../src/shared/cloud'

/** Shared links in the web version as it is built, served with its own headers. The server is a stand-in here; the real one is tested in cloud/tests/shares.test.ts. */

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const TOKEN = 'T'.repeat(43)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const SANDBOX = { 'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms', 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' }

class Server {
  /** What is behind the link, if it works. */
  doc: (Pick<SharedDocument, 'name' | 'kind'> & { text: string; version: number }) | null = null
  /** Files beside it, and pages of a board by the id of their element. */
  pages: Record<string, string> = {}
  role: Role = 'owner'
  shares: Share[] = []
  files: CloudFile[] = []
  broken = false
  /** Answers wait for this. What they say is decided before. */
  hold: Promise<void> | null = null
  /** Method and address of everything the page asked for. */
  readonly calls: string[] = []
  constructor(readonly page: Page, readonly url: string) {}

  async start() {
    await this.page.routeWebSocket(/./, (ws) => { this.calls.push(`WS ${ws.url()}`) })
    await this.page.route(/^http:\/\/localhost:\d+\/(api|shared)\//, async (route) => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname.replace('/api/v1', ''), method = req.method()
      this.calls.push(`${method} ${path}${url.search}`)
      const json = (value: unknown, status = 200, headers = {}) => route.fulfill({ status, json: value, headers })
      const { broken } = this
      await this.hold
      if (broken) return json({ error: { code: 'unavailable', message: 'The server is having a rest.' } }, 503)
      if (path.startsWith('/shared/')) {
        const [, , token, ...rest] = path.split('/'), what = rest.join('/'), api = url.pathname.startsWith('/api/')
        const known = req.headers()['if-none-match'], doc = token === TOKEN ? this.doc : null
        if (!doc) return json({ error: { code: 'not-found', message: 'This link does not work.' } }, 404)
        const tag = `"v${doc.version}"`
        // Playwright can't make this answer, so the server of the page gives it.
        if (api && known === tag) return route.continue()
        if (api && !what) return json({ name: doc.name, kind: doc.kind, version: `v${doc.version}`, updated: 1 }, 200, { etag: tag })
        if (api && what === 'content') return route.fulfill({ body: doc.text, headers: { etag: tag, 'content-type': 'application/octet-stream' } })
        if (api && what === 'fonts') return json([])
        if (!api && what.endsWith('.png')) return route.fulfill({ body: PNG, contentType: 'image/png' })
        const html = api ? undefined : what ? this.pages[decodeURIComponent(what)] : doc.text
        // As the server does, so that the page can tell where it is scrolled to.
        return html === undefined ? route.fulfill({ status: 404, body: 'Not found' }) : route.fulfill({ headers: SANDBOX, body: `${html}<script>{const [x,y]=(new URLSearchParams(location.search).get('at')||'0,0').split(',').map(Number);scrollTo(x,y);addEventListener('scroll',()=>parent.postMessage({canvasScroll:[scrollX,scrollY]},'*'))}</script>` })
      }
      if (path === '/config') return json({ google: true, password: true, email: true })
      if (path === '/me') return json({ user: { id: 'u1', name: 'Mira Chen', email: 'mira@example.com', image: null }, workspaces: [{ id: 'w1', name: 'Studio', role: this.role }] })
      if (path.endsWith('/changes')) return json({ files: this.files, seq: 1, more: false })
      if (path.endsWith('/content')) return route.fulfill({ body: '# Hello', headers: { etag: '"v1"' } })
      if (path === '/w/w1/shares') return json(this.shares)
      const file = /^\/w\/w1\/files\/(\w+)\/share$/.exec(path)?.[1]
      if (file && method === 'PUT') { this.shares.push({ file, url: `https://app.example/s/${'x'.repeat(42)}${this.calls.length}`, created: 1 }); return json(this.shares.at(-1)) }
      if (file && method === 'DELETE') { this.shares = this.shares.filter((s) => s.file !== file); return route.fulfill({ status: 204 }) }
      if (path.endsWith('/fonts')) return json([])
      return json({ error: { code: 'not-found', message: 'There is nothing here.' } }, 404)
    })
  }
  goto = (path: string) => this.page.goto(this.url + path)
  open = () => this.goto(`/s/${TOKEN}`)
  /** The page looks for something new whenever it gets the focus. */
  look = () => this.page.evaluate(() => window.dispatchEvent(new Event('focus')))
}

const test = base.extend<{ server: Server }, { site: string }>({
  site: [async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'openpleat-share-'))
    for (;;) try {
      execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error', '--outDir', dir], { env: { ...process.env, VITE_TARGET: 'web' }, stdio: 'pipe' })
      break
    } catch (e) {
      // Vite builds a project once at a time, and another test file can be building it just now.
      if (!/another Vite build/.test(String((e as { stderr?: Buffer }).stderr))) throw e
      await new Promise((done) => setTimeout(done, 500))
    }
    const rule = /^\/\*\n((?: {2}.+\n)+)/m.exec(readFileSync(join(dir, '_headers'), 'utf8'))![1]
    const headers = Object.fromEntries(rule.trim().split('\n').map((l) => /^\s*([^:]+): (.+)$/.exec(l)!.slice(1)))
    const http = createServer((req, res) => {
      if (req.url!.startsWith('/api/')) { res.writeHead(304).end(); return }
      const path = new URL(req.url!, 'http://x').pathname, file = path !== '/' && existsSync(join(dir, path)) ? join(dir, path) : join(dir, 'index.html')
      res.writeHead(200, { ...headers, 'content-type': TYPES[extname(file)] ?? 'text/plain' }).end(readFileSync(file))
    })
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
    await use(`http://localhost:${(http.address() as AddressInfo).port}`)
    http.close()
    rmSync(dir, { recursive: true, force: true })
  }, { scope: 'worker', timeout: 120_000 }],
  server: async ({ page, site }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => { if (!e.stack?.includes('expectHitTarget')) errors.push(`${e.message}\n${e.stack}`) })
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()) })
    const server = new Server(page, site)
    await server.start()
    await use(server)
    expect(errors, 'errors in the page').toEqual([])
  }
})

const at = { rotation: 0, opacity: 1 }
const text = (id: string, words: string, x = 0) => ({ ...at, id, type: 'text', x, y: 0, w: 260, h: 40, text: words, fontSize: 28, color: '#1f2430', align: 'left' })
const sticky = { ...at, id: 'n1', type: 'sticky', x: 0, y: 80, w: 180, h: 180, text: 'Ask Lee', fontSize: 16, color: '#1f2430', align: 'left', fill: '#ffe58a' }
const page1 = { ...at, id: 'h1', type: 'doc', kind: 'html', title: 'Prototype', content: '<h2>Try me</h2><button onclick="this.textContent=`Done`">Press</button>', x: 300, y: 0, w: 360, h: 260 }
const board = (first: object[], second: object[] = [text('b1', 'Second page')]) => JSON.stringify({ type: 'canvas-board', version: 2, background: '#ffffff', page: { id: 'p1', name: 'Plan' }, elements: first, pages: [{ id: 'p2', name: 'Later', background: '#ffffff', elements: second }] })
const boardDoc = () => ({ name: 'Launch.board', kind: 'canvas' as const, version: 1, text: board([text('a1', 'First page'), sticky, page1]) })
const LONG = `# Field notes\n\n![A dot](img/dot.png)\n\nSee [the site](https://example.com/a).\n\n${Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.`).join('\n\n')}\n`

/** Where an element is on the screen, and how large. */
const place = (page: Page, id: string) => page.locator(`[data-element="${id}"]`).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round) })
/** For looking at: SHOTS=folder keeps pictures. */
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }) }

test('a board can be looked at without an account, and nothing in it changed', async ({ server, page }) => {
  server.doc = boardDoc()
  server.pages = { h1: page1.content }
  await server.open()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Launch.board')
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page).toHaveTitle('Launch.board – Openpleat')
  await expect(page.locator('[data-element="a1"]')).toContainText('First page')
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex')
  // None of what the app has for editing, or for people with an account.
  for (const part of ['.toolbar', '.inspector', '.pages', '.workspace', '[role=tab]']) await expect(page.locator(part).filter({ visible: true }), part).toHaveCount(0)
  await expect(page.getByRole('button').filter({ visible: true })).toHaveCount(5 + 1)
  // Everything on the page is in view.
  const view = (await page.getByTestId('canvas').boundingBox())!
  for (const id of ['a1', 'n1', 'h1']) { const [x, y, w] = await place(page, id); expect(x > view.x && y > view.y && x + w < view.x + view.width, id).toBe(true) }
  await shot(page, 'board-light')

  // Dragging an element moves the board, not the element on it.
  const [x, y] = await place(page, 'n1'), [x1] = await place(page, 'a1')
  await page.mouse.move(x + 40, y + 60)
  await page.mouse.down()
  await page.mouse.move(x + 100, y + 90, { steps: 4 })
  await page.mouse.up()
  expect(await place(page, 'n1')).toEqual([x + 60, y + 30, expect.any(Number)])
  expect((await place(page, 'a1'))[0]).toBe(x1 + 60)
  for (const key of ['Delete', 'r', 't', 'ControlOrMeta+a', 'Delete', 'ControlOrMeta+d', 'ControlOrMeta+v', 'Escape']) await page.keyboard.press(key)
  await page.mouse.dblclick(x + 100, y + 90)
  await page.keyboard.type('changed')
  await expect(page.locator('[data-element]')).toHaveCount(3)
  await expect(page.locator('[data-element="n1"]')).toContainText('Ask Lee')
  await expect(page.locator('[contenteditable=true], textarea')).toHaveCount(0)

  // The keyboard moves and zooms.
  const before = await place(page, 'n1')
  await page.keyboard.press('ArrowRight')
  expect((await place(page, 'n1'))[0]).toBe(before[0] - 60)
  await page.keyboard.press('-')
  expect((await place(page, 'n1'))[2]).toBeLessThan(before[2])
  await page.keyboard.press('Shift+Digit1')
  expect(await place(page, 'n1')).toEqual([x, y, before[2]])

  // The page on it runs, in its frame.
  await page.mouse.dblclick(...(await place(page, 'h1')).slice(0, 2).map((v) => v + 80) as [number, number])
  await page.frameLocator('iframe.html-preview').getByRole('button', { name: 'Press' }).click()
  await expect(page.frameLocator('iframe.html-preview').getByRole('button', { name: 'Done' })).toBeVisible()
  await expect(page.locator('iframe.html-preview')).toHaveAttribute('sandbox', 'allow-scripts allow-popups allow-forms')

  await page.getByLabel('Page', { exact: true }).selectOption('Later')
  await expect(page.locator('[data-element="b1"]')).toContainText('Second page')
  await expect(page.locator('[data-element="a1"]')).toHaveCount(0)

  expect(server.calls.filter((c) => !c.includes(`/shared/${TOKEN}`))).toEqual([])
  expect(server.calls.filter((c) => !c.startsWith('GET '))).toEqual([])
})

test('two fingers zoom a board, one moves it', async ({ server, page }) => {
  server.doc = boardDoc()
  await server.open()
  await expect(page.locator('[data-element="n1"]')).toBeVisible()
  const [x, y, w] = await place(page, 'n1')
  const touch = (type: string, id: number, clientX: number, clientY: number) => page.getByTestId('canvas').dispatchEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 11, button: type === 'pointermove' ? -1 : 0, clientX, clientY, bubbles: true, cancelable: true })
  await touch('pointerdown', 11, x, y)
  await touch('pointermove', 11, x + 30, y + 10)
  expect(await place(page, 'n1')).toEqual([x + 30, y + 10, w])
  await touch('pointerdown', 12, x + 130, y + 10)
  await touch('pointermove', 12, x + 230, y + 10)
  expect((await place(page, 'n1'))[2]).toBe(w * 2)
  await touch('pointerup', 12, x + 230, y + 10)
  await touch('pointerup', 11, x + 30, y + 10)
  const still = await place(page, 'n1')
  await touch('pointermove', 11, x + 300, y)
  expect(await place(page, 'n1')).toEqual(still)
})

test('what is changed later shows by itself, and the view stays', async ({ server, page }) => {
  server.doc = boardDoc()
  await server.open()
  await page.getByLabel('Page', { exact: true }).selectOption('Later')
  await expect(page.locator('[data-element="b1"]')).toBeVisible()
  await page.keyboard.press('+')
  await page.keyboard.press('ArrowDown')
  const was = await place(page, 'b1')
  server.doc = { ...server.doc, name: 'Launch 2.board', version: 2, text: board([], [text('b1', 'Second page, later'), text('b2', 'New', 300)]) }
  await server.look()
  await expect(page.locator('[data-element="b2"]')).toContainText('New')
  await expect(page.locator('[data-element="b1"]')).toContainText('later')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Launch 2.board')
  expect(await place(page, 'b1')).toEqual(was)
  await expect(page.getByLabel('Page', { exact: true })).toHaveValue('p2')
  // Nothing new costs one question.
  server.calls.length = 0
  await server.look()
  await expect.poll(() => server.calls).toEqual([`GET /shared/${TOKEN}`])
  // Without a connection it can still be read. When the link is turned off it is gone.
  server.broken = true
  await server.look()
  await expect(page.locator('[data-element="b1"]')).toBeVisible()
  // Someone looks again while the last question is still open, which has the old answer.
  let answer = () => {}
  server.hold = new Promise((done) => { answer = done })
  server.calls.length = 0
  await server.look()
  await expect.poll(() => server.calls.length).toBe(1)
  server.broken = false
  server.doc = null
  await server.look()
  answer()
  await expect(page.getByRole('heading', { level: 1, name: 'This link does not work' })).toBeVisible()
  await expect(page.locator('[data-element]')).toHaveCount(0)
})

test('Markdown is shown as a document to read', async ({ server, page, context }) => {
  server.doc = { name: 'Notes.md', kind: 'markdown', version: 1, text: LONG }
  await server.open()
  await expect(page.getByRole('heading', { name: 'Field notes' })).toBeVisible()
  await expect(page.getByAltText('A dot')).toHaveJSProperty('naturalWidth', 1)
  expect(server.calls).toContain(`GET /shared/${TOKEN}/img/dot.png`)
  for (const part of ['.cm-editor', '.document-bar', '[contenteditable=true]', 'textarea', 'select']) await expect(page.locator(part), part).toHaveCount(0)
  await shot(page, 'markdown-light')

  const pane = page.locator('.pane.preview')
  await page.keyboard.press('End')
  await expect.poll(() => pane.evaluate((e) => e.scrollTop)).toBeGreaterThan(500)
  await page.waitForTimeout(400)
  const top = await pane.evaluate((e) => { e.scrollTop = 600; return e.scrollTop })
  server.doc = { ...server.doc, version: 2, text: LONG.replace('Paragraph 79.', 'The end.') }
  await server.look()
  await expect(page.getByText('The end.')).toHaveCount(1)
  expect(await pane.evaluate((e) => e.scrollTop)).toBe(top)

  await pane.evaluate((e) => { e.scrollTop = 0 })
  let referer: string | undefined = 'none yet'
  await context.route('https://example.com/**', (route) => { referer = route.request().headers().referer; return route.fulfill({ body: 'Elsewhere', contentType: 'text/html' }) })
  const [other] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'the site' }).click()])
  await other.waitForLoadState()
  expect(other.url()).toBe('https://example.com/a')
  expect(await other.evaluate(() => window.opener)).toBeNull()
  expect(referer).toBeUndefined()
  expect(server.calls.filter((c) => !c.includes(`/shared/${TOKEN}`))).toEqual([])
})

test('HTML runs in a sandboxed frame and keeps its place', async ({ server, page }) => {
  const html = (words: string) => `<!doctype html><title>x</title><h1>${words}</h1><p id=p></p><div style="height:4000px"></div><script>try { parent.document.title; p.textContent = 'open' } catch { p.textContent = 'closed ' + origin }</script>`
  server.doc = { name: 'Page.html', kind: 'html', version: 1, text: html('Hello') }
  await server.open()
  const frame = page.frameLocator('iframe.html-preview')
  await expect(frame.getByRole('heading')).toHaveText('Hello')
  await expect(frame.locator('#p')).toHaveText('closed null')
  await expect(page.locator('iframe.html-preview')).toHaveAttribute('sandbox', 'allow-scripts allow-popups allow-forms')
  await expect(page.locator('.cm-editor')).toHaveCount(0)
  await frame.locator('body').evaluate(() => scrollTo(0, 900))
  await page.waitForTimeout(300)
  server.doc = { ...server.doc, version: 2, text: html('Later') }
  await server.look()
  await expect(frame.getByRole('heading')).toHaveText('Later')
  expect(await frame.locator('body').evaluate(() => scrollY)).toBe(900)
  expect(server.calls.filter((c) => !c.startsWith(`GET /shared/${TOKEN}`))).toEqual([])
})

test('a link that does not work says so, and trouble can be tried again', async ({ server, page }) => {
  await server.open()
  await expect(page.getByRole('heading', { level: 1, name: 'This link does not work' })).toBeVisible()
  await expect(page.getByText('It was turned off, or the document was deleted.')).toBeVisible()
  await expect(page).toHaveTitle('This link does not work – Openpleat')
  await shot(page, 'gone')
  server.broken = true
  server.doc = { name: 'Notes.md', kind: 'markdown', version: 1, text: '# Back' }
  await server.open()
  await expect(page.getByText('The server is having a rest.')).toBeVisible()
  server.broken = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Back' })).toBeVisible()
  // A damaged board is no reason for an empty page.
  server.doc = { name: 'Bad.board', kind: 'canvas', version: 1, text: '{"type":' }
  await server.open()
  await expect(page.getByText('This board file is damaged or incomplete.')).toBeVisible()
})

test('fits a narrow screen in both themes', async ({ server, page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const docs = { board: boardDoc(), markdown: { name: 'A long name of a document that does not fit.md', kind: 'markdown' as const, version: 1, text: LONG } }
  server.pages = { h1: page1.content }
  for (const scheme of ['light', 'dark'] as const) for (const [name, doc] of Object.entries(docs)) {
    await page.emulateMedia({ colorScheme: scheme })
    server.doc = doc
    await server.open()
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
    await expect(page.locator(name === 'board' ? '[data-element="a1"]' : '.markdown-body h1')).toBeVisible()
    for (const part of await page.locator('.shared-bar > *:not(.shared-made), .zoombar').all()) { const b = (await part.boundingBox())!; expect(b.x > 0 && b.x + b.width < 320 && (b.y < 44 || name === 'board'), String(await part.getAttribute('class'))).toBe(true) }
    expect((await page.getByRole('heading', { level: 1 }).first().boundingBox())!.width).toBeGreaterThan(80)
    await page.waitForTimeout(400)
    await shot(page, `narrow-${name}-${scheme}`)
  }
  await page.getByRole('button', { name: 'Use the light theme' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.getByRole('button', { name: 'Use the dark theme' }).click()
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('system')
  await page.setViewportSize({ width: 1200, height: 760 })
  for (const [name, doc] of Object.entries(docs)) { server.doc = doc; await server.open(); await page.waitForTimeout(600); await shot(page, `${name}-dark`) }
})

const file = (id: string, name: string, kind: CloudFile['kind']): CloudFile => ({ id, workspace: 'w1', parent: null, name, kind, size: 7, version: 'v1', seq: 1, updated: 1, updatedBy: 'u1', deleted: false })

test('a member makes a link, copies it and turns it off', async ({ server, page }) => {
  server.files = [file('f1', 'Plan.md', 'markdown'), file('f2', 'Data.csv', 'other')]
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { (window as unknown as { copied: string }).copied = t } } }) })
  await server.goto('/w/w1/f/f1')
  await page.getByRole('button', { name: 'Share', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Share “Plan.md”' })
  await expect(dialog).toContainText('Make a link that anyone can open, without an account.')
  await expect(dialog).toContainText('changes in it later')
  // Whoever makes a link has to know that it gives out more than the text.
  await expect(dialog).toContainText('the pictures and other files it uses')
  await expect(dialog).toContainText('They can’t edit it')
  await shot(page, 'dialog-off')

  // A failure is said in the dialog.
  server.broken = true
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The server is having a rest.')
  server.broken = false
  await dialog.getByRole('button', { name: 'Create link' }).click()
  const link = dialog.getByLabel('Link', { exact: true })
  await expect(link).toHaveValue(server.shares[0]?.url ?? /app\.example/)
  await expect(link).toBeFocused()
  await expect(link).toHaveAttribute('readonly')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await shot(page, 'dialog-on')
  await dialog.getByRole('button', { name: 'Copy link' }).click()
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(server.shares[0].url)

  // It is still there the next time, also from the sidebar.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Shared', exact: true })).toBeFocused()
  await page.getByRole('treeitem', { name: 'Plan.md' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Share…' }).click()
  await expect(link).toHaveValue(server.shares[0].url)
  await expect(dialog).toContainText('this link never works again')
  await dialog.getByRole('button', { name: 'Turn off link' }).click()
  await expect(dialog.getByRole('button', { name: 'Create link' })).toBeVisible()
  await expect(link).toHaveCount(0)
  expect(server.shares).toEqual([])
  expect(server.calls.filter((c) => /share$/.test(c))).toEqual(['PUT /w/w1/files/f1/share', 'PUT /w/w1/files/f1/share', 'DELETE /w/w1/files/f1/share'])

  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 320, height: 640 })
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(link).toBeVisible()
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth)).toBe(true)
  await shot(page, 'dialog-narrow-dark')
})

test('a viewer can’t share', async ({ server, page }) => {
  server.role = 'viewer'
  server.files = [file('f1', 'Plan.md', 'markdown')]
  await server.goto('/w/w1/f/f1')
  await expect(page.getByRole('tab', { name: 'Plan.md' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await page.getByRole('treeitem', { name: 'Plan.md' }).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Open' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Share…' })).toHaveCount(0)
})
