import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './harness'

test('draws, snaps, connects, undoes and reopens a board', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(0, 0, 150, 100)
  await app.tool('Ellipse')
  await app.drag(320, 217, 440, 297)

  // Drop it 4px away from the rectangle's top edge: it must land exactly on it.
  await app.drag(380, 257, 380, 44, false)
  await expect(page.locator('[data-guide=line]').first()).toBeAttached()
  await page.mouse.up()
  await expect(page.locator('[data-guide]')).toHaveCount(0)

  await app.tool('Arrow')
  await app.drag(152, 52, 318, 41)
  await app.tool('Draw')
  await app.drag(20, 200, 160, 260)

  let [r, e, l, d] = await app.board()
  expect(r).toMatchObject({ type: 'shape', shape: 'rect', w: 150, h: 100 })
  expect(e.y).toBe(r.y)
  expect(l.aBind).toMatchObject({ id: r.id, nx: 1, ny: 0.5 })
  expect(l.bBind).toMatchObject({ id: e.id, nx: 0, ny: 0.5 })
  expect(d.points.length).toBeGreaterThan(4)

  // The arrow follows the ellipse.
  await app.tool('Select')
  await app.drag(380, 40, 460, 200)
  ;[r, e, l] = await app.board()
  expect(l.b).toEqual({ x: e.x, y: e.y + e.h / 2 })

  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('[data-element]')).toHaveCount(3)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(page.locator('[data-element]')).toHaveCount(4)

  const path = await app.save('b.board')
  await page.getByRole('button', { name: 'Close b.board' }).click()
  await expect(page.getByText('What are you making?')).toBeVisible()
  await app.openFile(path)
  await expect(page.locator('[data-element]')).toHaveCount(4)
})

test('has no edges: draws a million pixels away and zooms', async ({ app, page }) => {
  await app.newCanvas()
  const o = await app.origin()
  await page.mouse.move(o.x, o.y)
  await page.mouse.wheel(1_000_000, -1_000_000)
  await app.tool('Rectangle')
  await app.drag(0, 0, 200, 120)
  const [r] = await app.board()
  expect(r.x).toBeGreaterThan(900_000)
  expect(r.y).toBeLessThan(-900_000)
  expect(r).toMatchObject({ w: 200, h: 120 })
  const box = (await page.locator('[data-element]').boundingBox())!
  expect(Math.abs(box.x - o.x)).toBeLessThan(1)
  await page.keyboard.down('ControlOrMeta')
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 60)
  await page.keyboard.up('ControlOrMeta')
  await expect(page.getByLabel('Reset zoom')).toHaveText('2%')
  await page.getByLabel('Zoom to fit').click()
  await expect(page.getByLabel('Reset zoom')).toHaveText('100%')
  await expect(page.locator('[data-element]')).toBeInViewport()
})

test('embeds live Markdown and isolated HTML, then exports the board', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Add HTML document')
  const html = page.frameLocator('.html-preview')
  await expect(html.getByText('Click me')).toBeVisible()
  const card = (await page.locator('.doc-card').boundingBox())!
  await page.mouse.dblclick(card.x + 200, card.y + 200)
  await html.getByRole('button').click()
  await expect(html.getByText('Clicked!')).toBeVisible()
  const access = await page.frames().find((f) => f.url().includes('preview.localhost'))!.evaluate(() => {
    let parent = 'open'
    try { if (!window.parent.document) parent = 'blocked' } catch { parent = 'blocked' }
    return { parent, api: 'api' in window, origin: self.origin }
  })
  expect(access).toEqual({ parent: 'blocked', api: false, origin: 'null' })

  await page.keyboard.press('Escape')
  await page.mouse.click(card.x - 40, card.y - 20)
  await page.mouse.move(card.x + 100, card.y + 15)
  await page.mouse.down()
  await page.mouse.move(card.x + 340, card.y + 15, { steps: 5 })
  await page.mouse.up()
  // Moving a page must not reload it.
  await expect(html.getByText('Clicked!')).toBeVisible()

  await app.tool('Add Markdown document')
  const md = page.locator('[data-kind=markdown]')
  await expect(md.locator('h1')).toHaveText('New note')
  await md.getByRole('button', { name: 'Edit source' }).click()
  await md.locator('.cm-content').fill('# Plan\n\n- [x] Ship it\n- plain item\n\n| A | B |\n|---|---|\n| 1 | 2 |')
  await md.getByRole('button', { name: 'Show preview' }).click()
  await expect(md.locator('td').first()).toHaveText('1')
  await expect(md.locator('.checkbox.checked')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  const svg = (await app.exportAs('svg')).toString()
  expect(svg).toMatch(/>Plan<\/t(ext|span)>/)
  expect(svg).toContain('data:image/png;base64,')
  expect(svg).not.toContain('foreignObject')
  expect((await app.exportAs('pdf')).subarray(0, 5).toString()).toBe('%PDF-')
  await app.exportAs('png')
  // PDF and PNG come from the same drawing as the SVG.
  expect(app.converted.map((c) => c.to)).toEqual(['pdf', 'png'])
})

test('edits Markdown and HTML documents and exports each format', async ({ app, page }) => {
  const body = '# Title\n\nHello **world** <script>window.pwned=1</script><img src=x onerror="window.pwned=1">\n\n> Quote\n\n![dot](dot.svg)\n'
  writeFileSync(join(app.dir, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="red"/></svg>')
  const mdPath = join(app.dir, 'note.md')
  writeFileSync(mdPath, body)
  await app.openFile(mdPath)
  const pane = page.locator('.paper')
  await expect(pane.locator('h1')).toHaveText('Title')
  // Relative images load from the document's folder; scripts never run.
  await expect.poll(() => pane.locator('img[alt=dot]').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(60)
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false)
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+ArrowUp')
  await page.keyboard.type('Edited ')
  await expect(page.getByLabel('Unsaved changes')).toBeVisible()
  await app.menu('save')
  await expect.poll(() => readFileSync(mdPath, 'utf8')).toBe(`Edited ${body}`)
  expect((await app.exportAs('svg')).toString()).toMatch(/Quote<\/t(ext|span)>/)
  expect((await app.exportAs('pdf')).subarray(0, 5).toString()).toBe('%PDF-')
  await app.exportAs('png')

  writeFileSync(join(app.dir, 'page.css'), 'h1 { color: rgb(1, 2, 3) }')
  writeFileSync(join(app.dir, 'page.html'), '<link rel="stylesheet" href="page.css"><h1>Page</h1>')
  await app.openFile(join(app.dir, 'page.html'))
  await expect(page.frameLocator('section:not([hidden]) .html-preview').locator('h1')).toHaveCSS('color', 'rgb(1, 2, 3)')
  for (const f of ['pdf', 'png', 'svg'] as const) expect((await app.exportAs(f)).length).toBeGreaterThan(0)
})

test('asks before closing unsaved work', async ({ app, page }) => {
  await page.getByRole('button', { name: /^Markdown/ }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.type('x')
  await expect(page.getByLabel('Unsaved changes')).toBeVisible()
  await app.menu('close-tab')
  await expect.poll(() => app.prompts).toBe(1)
  await expect(page.getByRole('tab')).toHaveCount(1)
  app.closeAnswer = 'discard'
  await app.menu('close-tab')
  await expect(page.getByRole('tab')).toHaveCount(0)
})

test('groups and rotates', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(0, 0, 100, 100)
  await page.keyboard.press('ControlOrMeta+d')
  await expect(page.locator('[data-element]')).toHaveCount(2)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ControlOrMeta+g')
  const knob = (await page.locator('[data-handle=rotate]').first().boundingBox())!
  await page.mouse.move(knob.x + 5, knob.y + 5)
  await page.mouse.down()
  await page.mouse.move(knob.x + 120, knob.y - 40, { steps: 6 })
  await page.mouse.up()
  const [a, b] = await app.board()
  expect(a.groupId).toBeTruthy()
  expect(b.groupId).toBe(a.groupId)
  expect(a.rotation).toBeGreaterThan(10)
  expect(b.rotation).toBe(a.rotation)
})
