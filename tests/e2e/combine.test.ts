import type { Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

type Spot = [x: number, y: number]
const paint = { rotation: 0, opacity: 1, stroke: '#000000', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center' }
const shape = (id: string, kind: string, x: number, y: number, w: number, h: number, fill: string, more: object = {}) => ({ ...paint, id, type: 'shape', shape: kind, x, y, w, h, fill, ...more })
const props = (page: Page) => page.getByRole('complementary', { name: 'Properties' })
const layer = (page: Page, name: string | RegExp) => page.getByRole('treeitem', { name })
const elements = async (app: Harness) => (await app.saveAs()).elements
const outline = (page: Page) => page.locator('.overlay path.outline')

/** Colours of a picture at points given in CSS pixels, as #rrggbb. */
const colors = (page: Page, src: string, spots: Spot[], width?: number): Promise<string[]> => page.evaluate(async ({ src, spots, width }) => {
  const i = new Image()
  await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = src })
  const c = Object.assign(document.createElement('canvas'), { width: i.naturalWidth, height: i.naturalHeight }), g = c.getContext('2d')!, k = width ? i.naturalWidth / width : 1
  g.drawImage(i, 0, 0)
  return spots.map(([x, y]) => `#${[...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
}, { src, spots, width })
/** What the board shows at points on it. */
async function onScreen(app: Harness, spots: Spot[]) {
  const at: Spot[] = []
  for (const [x, y] of spots) { const p = await app.at(x, y); at.push([p.x, p.y]) }
  // The grid and the outline of what is selected are not part of the drawing.
  await app.page.mouse.move(5, 5)
  const png = await app.page.screenshot({ style: '.dots, .overlay { visibility: hidden }' })
  return colors(app.page, `data:image/png;base64,${png.toString('base64')}`, at, app.page.viewportSize()!.width)
}
/** What an exported SVG shows there. `corner` is the top left of the drawing on the board, 32 of which is margin. */
const inSvg = (app: Harness, svg: string, corner: Spot, spots: Spot[]) => colors(app.page, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, spots.map(([x, y]) => [x - corner[0] + 32, y - corner[1] + 32]))
async function click(app: Harness, x: number, y: number) { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
/** Everything a drawing refers to is in it, once. */
function expectWhole(svg: string) {
  const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
  expect(new Set(ids).size).toBe(ids.length)
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(id)
  expect(svg).not.toMatch(/NaN|undefined|Infinity/)
}

const PAPER = '#f6f7f9', RED = '#ff0000', BLUE = '#0000ff', GREEN = '#00ff00'

test('cuts a hole with the button, which cannot be clicked, and keeps it in the file and in exports', async ({ app, page }) => {
  await app.openBoard([shape('a', 'rect', 0, 0, 200, 200, RED), shape('b', 'ellipse', 50, 50, 100, 100, BLUE)])
  await page.keyboard.press('ControlOrMeta+a')
  await props(page).getByRole('button', { name: 'Subtract' }).click()
  await expect(page.locator('[data-element]')).toHaveCount(1)
  const [e] = await elements(app)
  expect(e).toMatchObject({ id: 'a', type: 'path', closed: true, fill: RED, x: 0, y: 0, w: 200, h: 200, points: { length: 4 }, subpaths: [{ length: 4 }] })
  const spots: Spot[] = [[100, 100], [20, 20], [100, 40], [56, 56]], seen = [PAPER, RED, RED, RED]
  expect(await onScreen(app, spots)).toEqual(seen)
  await page.keyboard.press('Escape')
  await click(app, 100, 100)
  await expect(outline(page)).toHaveCount(0)
  await click(app, 100, 40)
  await expect(outline(page)).toHaveCount(1)
  await page.keyboard.press('Escape')

  const svg = (await app.exportAs('svg')).toString()
  expectWhole(svg)
  expect(await inSvg(app, svg, [0, 0], spots)).toEqual(seen)
  for (const to of ['png', 'pdf'] as const) { await app.exportAs(to); expect(app.converted.at(-1)).toEqual({ to, svg }) }

  // The saved file, opened again, looks the same.
  await app.saveAs()
  writeFileSync(join(app.dir, 'copy.board'), readFileSync(app.savePath!))
  await page.getByRole('button', { name: /^Close out-/ }).click()
  await app.openFile(join(app.dir, 'copy.board'))
  await expect(page.locator('[data-element=a] path')).toHaveAttribute('d', /^M[^M]+ZM[^M]+Z$/)
  // The view of a board that was just opened settles first.
  await expect.poll(() => onScreen(app, spots)).toEqual(seen)
})

test('combines from the keyboard and the menu, each as one undo step', async ({ app, page }) => {
  await app.openBoard([shape('a', 'rect', 0, 0, 100, 100, RED, { rotation: 20 }), shape('b', 'heart', 60, 40, 120, 120, BLUE), shape('c', 'rect', 400, 0, 60, 60, GREEN)])
  const count = (n: number) => expect(page.locator('[data-element]')).toHaveCount(n), before = await elements(app)
  const both = async () => { await app.call('select_elements', { ids: ['a', 'b'] }); await expect(props(page).getByText('2 selected')).toBeVisible() }
  for (const key of ['U', 'S', 'I', 'E', 'F']) {
    await both()
    await page.keyboard.press(`Alt+Shift+${key}`)
    await count(2)
    const [a, c] = await elements(app)
    expect(a).toMatchObject({ id: 'a', type: 'path', fill: RED, rotation: 20 })
    expect(c).toEqual(before[2])
    await page.keyboard.press('ControlOrMeta+z')
    await count(3)
    expect(await elements(app)).toEqual(before)
  }
  await both()
  await page.mouse.move(5, 5)
  const p = await app.at(20, 50)
  await page.mouse.click(p.x, p.y, { button: 'right' })
  await page.getByRole('group', { name: 'Combine shapes' }).getByRole('menuitem', { name: 'Union' }).click()
  await count(2)
  await expect(outline(page)).toHaveCount(1)
  // Nothing in common: says so and leaves everything alone.
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Alt+Shift+I')
  await expect(page.getByText('Nothing would be left of these shapes.')).toBeVisible()
  await count(2)
})

test('turns the round corners of one shape into points', async ({ app, page }) => {
  await app.openBoard([shape('r', 'rect', 0, 0, 100, 100, RED, { radius: 20 })])
  const r = await app.at(50, 50)
  await page.mouse.click(r.x, r.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Flatten' }).click()
  const [flat] = await elements(app)
  expect(flat).toMatchObject({ type: 'path', points: { length: 8 } })
  expect(flat).not.toHaveProperty('radius')
})

test('shows the controls only for what they work on', async ({ app, page }) => {
  await app.openBoard([shape('a', 'rect', 0, 0, 100, 100, RED), shape('b', 'rect', 50, 50, 100, 100, BLUE), { ...paint, id: 't', type: 'text', x: 0, y: 200, w: 80, h: 27, text: 'Words', fontSize: 20, align: 'left' }])
  const button = (name: string) => props(page).getByRole('button', { name, exact: true })
  await click(app, 10, 10)
  await expect(button('Duplicate')).toBeVisible()
  for (const name of ['Union', 'Flatten', 'Use as mask', 'Remove mask']) await expect(button(name)).toHaveCount(0)
  await page.keyboard.down('Shift')
  await click(app, 130, 130)
  for (const name of ['Union', 'Subtract', 'Intersect', 'Exclude', 'Flatten', 'Use as mask']) await expect(button(name)).toBeVisible()
  await click(app, 20, 212)
  await page.keyboard.up('Shift')
  await expect(button('Use as mask')).toBeVisible()
  await expect(button('Union')).toHaveCount(0)
})

test('edits the points of a hole', async ({ app, page }) => {
  await app.openBoard([shape('a', 'rect', 0, 0, 200, 200, RED), shape('b', 'rect', 50, 50, 100, 100, BLUE)])
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Alt+Shift+S')
  await props(page).getByRole('button', { name: 'Edit points' }).click()
  await expect(page.locator('[data-handle^="point:"]')).toHaveCount(8)
  await expect(page.locator('[data-handle^="piece:"]')).toHaveCount(8)
  const [e] = await elements(app), [q] = e.subpaths[0], from = await app.at(q.x * 200, q.y * 200), to = await app.at(170, 30)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()
  const [m] = await elements(app)
  expect(m.points).toEqual(e.points)
  expect(m.subpaths[0][0].x * 200).toBeCloseTo(170, 0); expect(m.subpaths[0][0].y * 200).toBeCloseTo(30, 0)
  await expect(page.locator('.handle.on')).toHaveCount(1)
  await page.keyboard.press('Delete')
  expect((await elements(app))[0].subpaths[0]).toHaveLength(3)
})

const GROUP = [
  shape('z-low', 'rect', -300, 0, 100, 100, GREEN), shape('m', 'ellipse', 0, 0, 200, 200, GREEN),
  shape('p', 'rect', -50, -50, 150, 300, RED), shape('k', 'rect', 100, -50, 150, 300, BLUE, { rotation: 180, opacity: 0.5 })
]
const SPOTS: Spot[] = [[50, 100], [10, 10], [-30, 100], [150, 100], [195, 195]]
/** Half of the blue on the paper. */
const SEEN = [RED, PAPER, PAPER, '#7b7bfc', PAPER]

test('masks what is above the lowest element, on screen, for clicks and in every export', async ({ app, page }) => {
  await app.openBoard(GROUP)
  const [low, ...before] = await elements(app)
  await layer(page, 'Ellipse').click()
  await page.keyboard.down('Shift')
  await layer(page, 'Rectangle').first().click()
  await page.keyboard.up('Shift')
  await props(page).getByRole('button', { name: 'Use as mask' }).click()
  const saved = await app.saveAs()
  expect(saved.groups).toMatchObject([{ name: 'Mask group' }])
  const folder = saved.groups[0].id
  expect(saved.elements).toEqual([low, { ...before[0], groupId: folder, mask: true }, { ...before[1], groupId: folder }, { ...before[2], groupId: folder }])
  await page.keyboard.press('Escape')
  const same = (got: string[]) => got.forEach((c, i) => { for (const at of [1, 3, 5]) expect(Math.abs(parseInt(c.slice(at, at + 2), 16) - parseInt(SEEN[i].slice(at, at + 2), 16)), `${SPOTS[i]}: ${c}, not ${SEEN[i]}`).toBeLessThanOrEqual(4) })
  same(await onScreen(app, SPOTS))

  // Hidden parts and the mask itself cannot be clicked, and a marquee over them selects nothing.
  for (const [x, y] of [[10, 10], [-30, 100], [60, 240]]) { await click(app, x, y); await expect(outline(page)).toHaveCount(0) }
  const p = await app.at(-40, -45), q = await app.at(-3, 60)
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(q.x, q.y, { steps: 4 }); await page.mouse.up()
  await expect(outline(page)).toHaveCount(0)
  await click(app, 50, 100)
  await expect(props(page).getByText('3 selected')).toBeVisible()
  await expect(layer(page, 'Ellipse, mask').getByRole('button', { name: 'Remove mask' })).toBeVisible()

  await page.keyboard.press('Escape')
  const svg = (await app.exportAs('svg')).toString()
  expectWhole(svg)
  // Only what shows counts for the size: from the green square to the edge of the mask.
  expect(svg).toContain('viewBox="0 0 564 264"')
  same(await inSvg(app, svg, [-300, 0], SPOTS))
  for (const to of ['png', 'pdf'] as const) { await app.exportAs(to); expect(app.converted.at(-1)).toEqual({ to, svg }) }
  const file = join(app.dir, 'masked.html')
  writeFileSync(file, await app.exportAs('html'))
  const web = await page.context().newPage()
  await web.setViewportSize({ width: 564, height: 264 })
  await web.goto(`file://${file}`)
  same(await colors(page, `data:image/png;base64,${(await web.screenshot()).toString('base64')}`, SPOTS.map(([x, y]): Spot => [x + 332, y + 32]), 564))
  await web.close()
  // Exporting only what is masked keeps the mask.
  await click(app, 50, 100)
  await click(app, 50, 100)
  await layer(page, 'Rectangle').nth(1).click()
  same((await inSvg(app, (await app.exportAs('svg')).toString(), [0, 0], SPOTS.slice(0, 2))))

  await page.keyboard.press('Escape')
  await click(app, 50, 100)
  await props(page).getByRole('button', { name: 'Remove mask' }).click()
  await expect(layer(page, /, mask$/)).toHaveCount(0)
  expect(await onScreen(app, [[-30, 100], [60, 240]])).toEqual([RED, RED])
  await page.keyboard.press('ControlOrMeta+z')
  same(await onScreen(app, SPOTS))
  await page.keyboard.press('ControlOrMeta+z')
  expect((await app.saveAs())).toMatchObject({ elements: [low, ...before] })
  expect((await app.saveAs()).groups).toBeUndefined()
})

test('a mask can be moved once selected, and stays a mask in its folder only', async ({ app, page }) => {
  await app.openBoard([{ ...GROUP[1], groupId: 'g', mask: true }, { ...GROUP[2], groupId: 'g' }], [{ id: 'g', name: 'Photos' }])
  expect(await onScreen(app, [[50, 100], [10, 10]])).toEqual([RED, PAPER])
  await layer(page, 'Ellipse, mask').click()
  await expect(outline(page)).toHaveCount(1)
  await app.at(60, 100).then((p) => page.mouse.move(p.x, p.y))
  await page.keyboard.down('ControlOrMeta')
  const to = await app.at(0, 40)
  await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up()
  await page.keyboard.up('ControlOrMeta')
  const [m, p] = await elements(app)
  expect(m.x).toBeCloseTo(-60, 0); expect(m.y).toBeCloseTo(-60, 0)
  expect(p).toMatchObject({ x: -50, y: -50 })
  expect(await onScreen(app, [[10, 10], [95, 135]])).toEqual([RED, PAPER])
  // A double-click does not start writing on something that does not show.
  await page.mouse.dblclick(to.x, to.y)
  await expect(page.getByLabel('Element text')).toHaveCount(0)
  // Hidden, it does not cut. Out of its folder it is an ordinary shape.
  await layer(page, 'Ellipse, mask').getByRole('button', { name: 'Hide' }).click()
  await expect.poll(() => onScreen(app, [[95, 135]])).toEqual([RED])
  await layer(page, 'Ellipse, mask').getByRole('button', { name: 'Show' }).click()
  await layer(page, 'Photos').getByRole('button', { name: 'Ungroup' }).click()
  await expect(layer(page, /, mask$/)).toHaveCount(0)
  expect((await elements(app))[0]).not.toHaveProperty('mask')
  await expect(page.locator('[data-element]')).toHaveCount(2)
})

test('documents in a mask keep running, and only their visible part can be used', async ({ app, page }) => {
  const html = '<body style="margin:0;background:#00ff00"><button style="position:absolute;left:100px;top:60px" onclick="this.textContent=\'Clicked\'">Press</button>'
  await app.openBoard([
    shape('zz', 'rect', 100, 50, 250, 150, '#ffffff'),
    { id: 'aa', type: 'doc', kind: 'html', title: 'Page', content: html, x: 0, y: 0, w: 400, h: 300, rotation: 0, opacity: 1 },
    { id: 'bb', type: 'doc', kind: 'markdown', title: 'Note', content: '# Inside', x: 60, y: 160, w: 200, h: 200, rotation: 0, opacity: 1 }
  ])
  const button = page.locator('[data-element=aa] iframe').contentFrame().getByRole('button'), order = () => page.locator('[data-element]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.element))
  await expect(button).toHaveText('Press')
  await button.evaluate((b) => (b as HTMLElement).click())
  await expect(button).toHaveText('Clicked')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Alt+Shift+M')
  await expect(page.locator('[data-element=aa] .doc-card')).toHaveCSS('clip-path', /^path\(/)
  // Not reloaded, by the mask, by moving it or by removing it.
  await expect(button).toHaveText('Clicked')
  expect(await order()).toEqual(['aa', 'bb'])
  await page.keyboard.press('Escape')
  expect(await onScreen(app, [[330, 190], [20, 60], [390, 290]])).toEqual([GREEN, PAPER, PAPER])
  await layer(page, 'Rectangle, mask').click()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft')
  expect(await onScreen(app, [[330, 190], [75, 100]])).toEqual([PAPER, GREEN])
  await expect(button).toHaveText('Clicked')
  // The buttons of a card do not work where it is cut away, and its page does where it shows.
  const under = (x: number, y: number) => app.at(x, y).then((p) => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-element]')?.getAttribute('data-element') ?? null, [p.x, p.y]))
  expect([await under(200, 16), await under(200, 100), await under(100, 300)]).toEqual([null, 'aa', null])
  await layer(page, 'Page').click()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-element=aa] .doc-card')).toHaveClass(/active/)
  await button.evaluate((b) => { b.textContent = 'Again' })
  await button.click()
  await expect(button).toHaveText('Clicked')
  await click(app, -60, -60)
  await expect(outline(page)).toHaveCount(0)
  const svg = (await app.exportAs('svg')).toString()
  expectWhole(svg)
  expect(svg.match(/ clip-path="url\(#mask-/g)).toHaveLength(2)
  expect((await app.exportAs('html')).toString()).toMatch(/<div class="card" style="clip-path:path\('M[^"']+'\)">/)
  await page.keyboard.press('Escape')
  await layer(page, 'Rectangle, mask').getByRole('button', { name: 'Remove mask' }).click()
  await expect(page.locator('[data-element=aa] .doc-card')).toHaveCSS('clip-path', 'none')
  await expect(button).toHaveText('Clicked')
  expect(await order()).toEqual(['aa', 'bb', 'zz'])
})

test('masks within masks, blending and a blurred background look the same in an export', async ({ app }) => {
  await app.openBoard([
    shape('u', 'rect', 0, 0, 300, 300, '#ffff00'),
    shape('m', 'rect', 50, 50, 200, 200, GREEN, { groupId: 'g', mask: true }), shape('a', 'rect', 0, 0, 300, 100, '#00ffff', { groupId: 'g', blend: 'multiply' }),
    shape('n', 'ellipse', 150, 100, 200, 200, GREEN, { groupId: 'h', mask: true }), shape('b', 'rect', 100, 100, 300, 300, BLUE, { groupId: 'h' }),
    shape('c', 'rect', 60, 60, 40, 180, '#ffffff80', { groupId: 'g', effects: [{ type: 'background-blur', blur: 10 }] })
  ], [{ id: 'g', name: 'Outer' }, { id: 'h', name: 'Inner', parentId: 'g' }])
  const spots: Spot[] = [[20, 20], [200, 70], [270, 70], [200, 200], [265, 200], [120, 200], [160, 110], [80, 200]]
  const seen = await onScreen(app, spots)
  // Multiplied within the outer mask; blue only where both masks are.
  expect(seen.slice(0, 7)).toEqual(['#ffff00', GREEN, '#ffff00', BLUE, '#ffff00', '#ffff00', '#ffff00'])
  const svg = (await app.exportAs('svg')).toString(), drawn = await inSvg(app, svg, [0, 0], spots)
  expectWhole(svg)
  drawn.forEach((c, i) => { for (const at of [1, 3, 5]) expect(Math.abs(parseInt(c.slice(at, at + 2), 16) - parseInt(seen[i].slice(at, at + 2), 16)), `${spots[i]}: ${c}, not ${seen[i]}`).toBeLessThanOrEqual(3) })
})

test('AI apps can combine, flatten, mask and read all of it back', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const { created } = await app.call('create_elements', { elements: [
    { type: 'rectangle', x: 0, y: 0, width: 100, height: 100, fill: RED, radius: 0, text: 'Low' }, { type: 'ellipse', x: 25, y: 25, width: 50, height: 50, text: 'Up' },
    { type: 'rectangle', x: 300, y: 0, width: 100, height: 100, radius: 10 }, { type: 'text', x: 320, y: 20, text: 'A text that is long' }, { type: 'sticky', x: 350, y: 50 }
  ] })
  const [a, b, c, t, s] = created.map((e: { id: string }) => e.id), full = async (ids: string[]) => (await app.call('read_elements', { ids, detail: 'full' })).elements
  const cut = await app.call('combine_elements', { ids: [b, a], action: 'subtract' })
  expect(cut).toMatchObject({ created: { id: a, type: 'path', x: 0, y: 0, width: 100, height: 100 }, outlines: 2, removed: { ids: [b] }, texts: [{ type: 'text' }, { type: 'text' }] })
  const [ring] = await full([a])
  expect(ring).toMatchObject({ type: 'path', closed: true, fill: RED, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], subpaths: [{ length: 4 }] })
  expect(ring.subpaths[0][0]).toMatchObject({ in: { x: expect.any(Number) }, out: { x: expect.any(Number) } })
  // Writing back what was read changes nothing, and a hole can be drawn, changed and taken away.
  expect(await app.call('update_elements', { updates: [{ ids: [a], points: ring.points, subpaths: ring.subpaths }] })).toMatchObject({ count: 0 })
  await app.call('update_elements', { updates: [{ ids: [a], subpaths: [[[10, 10], [10, 90], [90, 90], [90, 10]]] }] })
  expect((await full([a]))[0]).toMatchObject({ width: 100, points: { length: 4 }, subpaths: [[{ x: 10, y: 10 }, { x: 10, y: 90 }, { x: 90, y: 90 }, { x: 90, y: 10 }]] })
  await app.call('update_elements', { updates: [{ ids: [a], subpaths: [] }] })
  expect((await full([a]))[0]).not.toHaveProperty('subpaths')
  const { created: [made] } = await app.call('create_elements', { elements: [{ type: 'path', closed: true, points: [[0, 300], [90, 300], [40, 380]], subpaths: [[[30, 320], [40, 350], [55, 320]], [[200, 300], [290, 300], [240, 380]]] }] })
  expect(made).toMatchObject({ x: 0, y: 300, width: 290, height: 80 })

  expect(await app.call('combine_elements', { ids: [c], action: 'flatten' })).toMatchObject({ created: { id: c, type: 'path' }, outlines: 1 })
  expect((await full([c]))[0].points).toHaveLength(8)
  const { mask, folder, name, masked } = await app.call('combine_elements', { ids: [t, c, s], action: 'mask' })
  expect([mask, name, masked.ids]).toEqual([c, 'Mask group', [t, s]])
  expect(await full([folder])).toMatchObject([{ id: c, mask: true, folder }, { id: t, masked_by: [c], folder }, { id: s, masked_by: [c] }])
  await expect(page.locator(`[data-element="${s}"] > svg`)).toHaveCSS('clip-path', /^path\(/)
  await app.call('take_picture', { ids: [s] })
  expect(app.converted.at(-1)!.svg).toContain('clip-path="url(#mask-')
  const before = await full([folder])
  expect(await app.call('combine_elements', { ids: [folder], action: 'unmask' })).toEqual({ unmasked: { count: 1, ids: [c] } })
  for (const e of await full([folder])) { expect(e).not.toHaveProperty('mask'); expect(e).not.toHaveProperty('masked_by') }
  await app.call('undo_redo', { action: 'undo' })
  expect(await full([folder])).toEqual(before)

  for (const [args, why] of [
    [{ ids: [a], action: 'union' }, 'union needs 2 or more visible shapes or closed paths'], [{ ids: [a, t], action: 'exclude' }, 'and nothing else'], [{ ids: [a, made.id], action: 'intersect' }, 'Nothing would be left'],
    [{ ids: [t, s], action: 'mask' }, 'the lowest of them a shape'], [{ ids: [a], action: 'unmask' }, 'none of these is a mask'], [{ ids: ['nope', a], action: 'union' }, 'nothing on this board'], [{ ids: [a], action: 'melt' }, 'action must be one of']
  ] as const) await expect(app.call('combine_elements', args), why).rejects.toThrow(why)
  await expect(app.call('update_elements', { updates: [{ ids: [s], subpaths: [] }] })).rejects.toThrow('subpaths does not apply to type sticky')
  await expect(app.call('update_elements', { updates: [{ ids: [a], subpaths: [[[1, 2, 3], [4, 5]]] }] })).rejects.toThrow('updates[0].subpaths[0][0] must be [x, y]')
})
