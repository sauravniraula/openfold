import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, type Harness } from './harness'

/** Exports as HTML and opens the file on its own, away from the app and the document's folder. */
async function openExport(app: Harness) {
  const html = (await app.exportAs('html')).toString()
  const file = join(app.dir, 'exported.html')
  writeFileSync(file, html)
  const page = await app.page.context().newPage()
  const requests: string[] = []
  page.on('request', (r) => { if (/^(https?|preview):/.test(r.url())) requests.push(r.url()) })
  await page.goto(pathToFileURL(file).href)
  return { html, page, requests }
}

test('exports a board as a page with live documents', async ({ app }) => {
  const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h, rotation: 0, opacity: 1 })
  const text = { fontSize: 16, color: '#1f2430', align: 'center' }
  const paint = { stroke: '#1f2430', strokeWidth: 2, dash: 'solid' }
  const path = join(app.dir, 'plan.board')
  await app.newCanvas()
  // Start from what the app writes, so the file format is always the current one.
  const saved = await app.save('plan.board')
  const board = JSON.parse(readFileSync(saved, 'utf8'))
  board.elements = [
    { ...at(0, 0, 200, 100), id: 's', type: 'shape', shape: 'rect', radius: 0, fill: '#ff0000', ...paint, ...text, text: 'Tom & <b>Jerry</b>', rotation: 30 },
    { ...at(300, 0, 400, 300), id: 'm1', type: 'doc', kind: 'markdown', title: 'First', content: '# Plan\n\n[jump](#end)\n\n## End' },
    { ...at(300, 400, 400, 300), id: 'm2', type: 'doc', kind: 'markdown', title: 'Second', content: '# Plan\n\n## End' },
    { ...at(800, 0, 400, 300), id: 'h', type: 'doc', kind: 'html', title: 'Page "x"', content: '<button onclick="this.textContent=\'Done\'">Go</button><p id="o"></p><script>try{parent.document.title;o.textContent="open"}catch{o.textContent="blocked"}</script>' },
    { ...at(0, 600, 50, 50), id: 'x', type: 'shape', shape: 'rect', radius: 0, fill: '#00ff00', ...paint, ...text, text: 'Secret', hidden: true }
  ]
  writeFileSync(path, JSON.stringify(board))
  await app.page.getByRole('button', { name: 'Close plan.board' }).click()
  await app.openFile(path)
  await expect(app.page.locator('[data-element]')).toHaveCount(4)

  const { html, page, requests } = await openExport(app)
  await expect(page).toHaveTitle('plan')
  await expect(page.locator('svg text').first()).toContainText('Tom & <b>Jerry</b>')
  expect(html).not.toContain('Secret')

  // Documents keep their place, and repeated headings do not steal each other's links.
  const [first, second] = [page.locator('.card').nth(0), page.locator('.card').nth(1)]
  const [a, b] = [(await first.boundingBox())!, (await second.boundingBox())!]
  expect([b.x - a.x, b.y - a.y, a.width, a.height]).toEqual([0, 400, 400, 300])
  const ids = await page.locator('[id]').evaluateAll((els) => els.map((e) => e.id))
  expect(new Set(ids).size).toBe(ids.length)
  const target = decodeURIComponent((await first.getByRole('link', { name: 'jump' }).getAttribute('href'))!.slice(1))
  expect(await first.locator('h2').getAttribute('id')).toBe(target)

  const frame = page.frameLocator('iframe')
  await frame.getByRole('button').click()
  await expect(frame.getByRole('button')).toHaveText('Done')
  await expect(frame.locator('#o')).toHaveText('blocked')
  expect(requests).toEqual([])
})

test('exports Markdown as one self-contained page', async ({ app }) => {
  writeFileSync(join(app.dir, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="red"/></svg>')
  const path = join(app.dir, 'note.md')
  writeFileSync(path, '# Title\n\n<script>window.pwned=1</script>\n\n![dot](dot.svg) ![gone](missing.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n')
  await app.openFile(path)
  await expect(app.page.locator('.paper h1')).toHaveText('Title')

  const { html, page, requests } = await openExport(app)
  await expect(page).toHaveTitle('note')
  const dot = page.locator('img[alt=dot]')
  expect(await dot.evaluate((i: HTMLImageElement) => [i.src.slice(0, 22), i.naturalWidth > 0, i.width, i.height])).toEqual(['data:image/png;base64,', true, 60, 40])
  // Browsers leave tables uncollapsed, so this proves the page brought its own styles.
  await expect(page.locator('table')).toHaveCSS('border-collapse', 'collapse')
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false)
  expect(html).not.toMatch(/preview:|preview\.localhost/)
  expect(requests).toEqual([])
})

test('exports an HTML document unchanged', async ({ app, page }) => {
  const source = '<!doctype html>\n<title>Päge</title>\n<h1>Hi</h1><script>1 < 2</script>\n'
  const path = join(app.dir, 'page.html')
  writeFileSync(path, source)
  await app.openFile(path)
  await expect(page.frameLocator('.html-preview').locator('h1')).toHaveText('Hi')
  expect((await app.exportAs('html')).toString()).toBe(source)
})
