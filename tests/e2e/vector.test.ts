import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LineEl, PathEl, PathPt, Pt } from '../../src/renderer/src/canvas/model'
import { expect, test, type Harness } from './harness'

const near = (p: Pt, q: Pt, by = 1) => { expect(Math.abs(p.x - q.x), `${JSON.stringify(p)} is not at ${JSON.stringify(q)}`).toBeLessThanOrEqual(by); expect(Math.abs(p.y - q.y), `${JSON.stringify(p)} is not at ${JSON.stringify(q)}`).toBeLessThanOrEqual(by) }
const count = (app: Harness, n: number) => expect(app.page.locator('[data-element]')).toHaveCount(n)
/** The zoom, and where a point of the page is on the board. */
async function view(app: Harness) {
  const style = await app.page.locator('.world').evaluate((w) => (w as HTMLElement).style.transform), [z, x, y] = style.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number)
  const canvas = (await app.page.getByTestId('canvas').boundingBox())!
  return { z, toBoard: (p: Pt): Pt => ({ x: (p.x - canvas.x) / z - x, y: (p.y - canvas.y) / z - y }), toPage: (p: Pt): Pt => ({ x: (p.x + x) * z + canvas.x, y: (p.y + y) * z + canvas.y }) }
}
/** Centre of a handle on the page. */
async function handle(app: Harness, name: string): Promise<Pt> {
  const b = (await app.page.locator(`[data-handle="${name}"]`).boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
async function pull(app: Harness, from: Pt, to: Pt, release = true) {
  const { mouse } = app.page
  await mouse.move(from.x, from.y)
  await mouse.down()
  await mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 })
  await mouse.move(to.x, to.y, { steps: 3 })
  if (release) await mouse.up()
}
const points = (e: PathEl): Pt[] => e.points.map((p) => ({ x: e.x + p.x * e.w, y: e.y + p.y * e.h }))
const only = async (app: Harness) => (await app.board()).at(-1)
/** Clicks of the pen, relative to the harness origin. */
async function clicks(app: Harness, ...at: [number, number][]) {
  const o = await app.origin()
  for (const [x, y] of at) await app.page.mouse.click(o.x + x, o.y + y)
}

test('keeps shapes and lines behind two buttons that remember the last choice', async ({ app, page }) => {
  await app.newCanvas()
  const bar = page.getByRole('toolbar'), button = (name: string) => bar.getByRole('button', { name, exact: true })
  await expect(button('Rectangle')).toBeVisible()
  await expect(button('Arrow')).toBeVisible()
  await expect(button('Cloud')).toHaveCount(0)
  await button('More shapes').click()
  await expect(bar.getByRole('group', { name: 'All shapes' }).getByRole('button')).toHaveCount(18)
  await page.keyboard.press('Escape')
  await expect(button('Cloud')).toHaveCount(0)

  const names = ['Rounded rectangle', 'Pentagon', 'Hexagon', 'Octagon', 'Parallelogram', 'Trapezoid', 'Right triangle', 'Cylinder', 'Cloud', 'Speech bubble', 'Heart', 'Cross', 'Block arrow']
  for (const [i, name] of names.entries()) {
    await app.tool(name)
    await expect(button(name)).toHaveAttribute('aria-pressed', 'true')
    await app.drag((i % 5) * 130, Math.floor(i / 5) * 130, (i % 5) * 130 + 110, Math.floor(i / 5) * 130 + 90)
  }
  // The last shape stays in reach, and so does one picked with its key.
  await expect(button('Block arrow')).toBeVisible()
  await page.keyboard.press('o')
  await expect(button('Ellipse')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')

  const els = await app.board()
  expect(els.map((e: { shape: string }) => e.shape)).toEqual(['rect', 'pentagon', 'hexagon', 'octagon', 'parallelogram', 'trapezoid', 'right-triangle', 'cylinder', 'cloud', 'speech-bubble', 'heart', 'cross', 'block-arrow'])
  expect(els[0].radius).toBeGreaterThan(10)
  for (const e of els) expect(e).toMatchObject({ w: 110, h: 90 })
  await expect(page.getByRole('treeitem', { name: 'Speech bubble' })).toBeVisible()

  // Clicking beside a shape inside its box does not select it, and all of them hold text.
  await clicks(app, [4 * 130 + 100, 130 + 85])
  await expect(page.locator('.overlay .outline')).toHaveCount(0)
  await clicks(app, [2 * 130 + 55, 130 + 50])
  await page.keyboard.press('Enter')
  await page.keyboard.type('Stored')
  await page.keyboard.press('Escape')
  expect((await app.board())[7].text).toBe('Stored')
})

test('bends a line by its middle at another zoom, and straightens it', async ({ app, page }) => {
  await app.newCanvas()
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Zoom in' }).click()
  await app.tool('Curve')
  await app.drag(100, 250, 400, 250)
  const v = await view(app), start: LineEl = await only(app)
  expect(v.z).toBeCloseTo(1.5625)
  expect(start).toMatchObject({ route: 'curve', bend: { x: 0, y: -0.25 } })
  // The box is that of the curve, and the visible line passes through the handle.
  expect(start.h).toBeCloseTo(start.w / 4)
  near(v.toBoard(await handle(app, 'bend')), { x: start.a.x + start.w / 2, y: start.a.y - start.w / 4 })

  const from = await handle(app, 'bend')
  await pull(app, from, { x: from.x + 60, y: from.y + 200 })
  near(await handle(app, 'bend'), { x: from.x + 60, y: from.y + 200 }, 6)
  const bent: LineEl = await only(app)
  expect(bent.y).toBeCloseTo(start.a.y)
  expect(bent.h).toBeGreaterThan(60)
  // Abandoning a drag leaves everything as it was.
  await pull(app, await handle(app, 'bend'), { x: from.x, y: from.y }, false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(await only(app)).toEqual(bent)
  await page.keyboard.press('ControlOrMeta+z')
  expect(await only(app)).toEqual(start)
  await page.keyboard.press('ControlOrMeta+Shift+z')

  // Only the curve itself can be clicked.
  const o = await app.origin()
  await page.mouse.click(o.x + 250, o.y + 252)
  await expect(page.locator('[data-handle=bend]')).toHaveCount(0)
  const m = v.toPage({ x: (bent.a.x + bent.b.x) / 2 + (bent.b.x - bent.a.x) * bent.bend!.x, y: bent.a.y + (bent.b.x - bent.a.x) * bent.bend!.y })
  await page.mouse.click(m.x, m.y)
  const at = await handle(app, 'bend')
  await page.mouse.dblclick(at.x, at.y)
  expect(await only(app)).toMatchObject({ route: 'curve', bend: { x: 0, y: 0 }, h: 0 })
  await page.getByRole('radiogroup', { name: 'Line route' }).getByRole('radio', { name: 'Straight' }).click()
  expect(await only(app)).not.toHaveProperty('route')
})

test('routes elbow connectors around the shapes they are attached to', async ({ app }) => {
  await app.newCanvas()
  await app.tool('Rectangle')
  await app.drag(0, 0, 120, 80)
  await app.tool('Rectangle')
  await app.drag(300, 180, 420, 260)
  await app.tool('Elbow')
  await app.drag(121, 41, 299, 219)
  const line = async () => (await app.board()).find((e: LineEl) => e.type === 'line') as LineEl
  let l = await line()
  expect(l).toMatchObject({ route: 'elbow', endArrow: true, aBind: { nx: 1, ny: 0.5 }, bBind: { nx: 0, ny: 0.5 } })
  expect(l.via).toEqual([{ x: (l.a.x + l.b.x) / 2, y: l.a.y }, { x: (l.a.x + l.b.x) / 2, y: l.b.y }])
  // Moved to the other side, it still leaves to the right and arrives from the left.
  await app.drag(360, 240, 100, 400)
  l = await line()
  expect(l.via!.length).toBe(4)
  expect(l.via![0].x).toBeGreaterThan(l.a.x)
  expect(l.via!.at(-1)!.x).toBeLessThan(l.b.x)
  const pts = [l.a, ...l.via!, l.b]
  expect(pts.every((p, i) => !i || p.x === pts[i - 1].x || p.y === pts[i - 1].y)).toBe(true)
})

test('snaps line ends to the outline of a shape, unless ⌘ or Ctrl is held', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Triangle')
  await app.drag(200, 100, 400, 300)
  const [t] = await app.board()
  await app.tool('Line')
  await app.drag(50, 400, 355, 203)
  const l: LineEl = await only(app)
  expect(l.bBind).toMatchObject({ id: t.id, nx: 1, ny: 0.5 })
  near(l.b, { x: t.x + 150, y: t.y + 100 }, 0.001)
  // Another path point lines up with the triangle's right edge and shows why.
  await page.keyboard.press('b')
  const o = await app.origin()
  await page.mouse.move(o.x + 397, o.y + 420)
  await expect(page.locator('[data-guide=line]').first()).toBeAttached()
  await page.mouse.click(o.x + 397, o.y + 420)
  await page.mouse.click(o.x + 520, o.y + 423)
  await page.keyboard.down('ControlOrMeta')
  await page.mouse.click(o.x + 523, o.y + 503)
  await page.keyboard.up('ControlOrMeta')
  await page.keyboard.press('Enter')
  const p = points(await only(app)), v = await view(app), free = v.toBoard({ x: o.x + 523, y: o.y + 503 })
  expect(p[0].x).toBeCloseTo(t.x + 200, 3)
  // The second point is level with the first, the third was placed freely.
  expect(p[1].y).toBeCloseTo(p[0].y, 3)
  near(p[2], free, 0.01)
  await expect(page.locator('[data-guide]')).toHaveCount(0)
})

test('draws open and closed paths with the pen', async ({ app, page }) => {
  await app.newCanvas()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  const o = await app.origin(), pen = page.getByTestId('pen-preview')
  await app.tool('Pen')
  await clicks(app, [100, 100], [300, 100])
  await app.drag(300, 250, 230, 250)
  await page.mouse.move(o.x + 180, o.y + 320)
  await expect(pen.locator('.next')).toBeAttached()
  await clicks(app, [140, 300])
  await expect(pen.locator('rect')).toHaveCount(4)
  await page.keyboard.press('Backspace')
  await expect(pen.locator('rect')).toHaveCount(3)
  await count(app, 0)
  // Pressing the first point closes the path.
  await page.mouse.click(o.x + 103, o.y + 102)
  await expect(pen).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')
  let e: PathEl = await only(app)
  expect(e).toMatchObject({ type: 'path', closed: true, fill: 'none' })
  expect(e.points).toHaveLength(3)
  expect(e.points[2]).toMatchObject({ in: expect.anything(), out: expect.anything() })
  expect(e.points[0]).not.toHaveProperty('in')
  const v = await view(app)
  near(points(e)[0], v.toBoard({ x: o.x + 100, y: o.y + 100 }))
  near(points(e)[2], v.toBoard({ x: o.x + 300, y: o.y + 250 }))
  await page.keyboard.press('ControlOrMeta+z')
  await count(app, 0)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await count(app, 1)

  // Shift keeps to steps of 15 degrees; a double-click ends the path without another point.
  await page.keyboard.press('b')
  await clicks(app, [450, 100])
  await page.keyboard.down('Shift')
  await clicks(app, [560, 112])
  await page.keyboard.up('Shift')
  await page.mouse.dblclick(o.x + 560, o.y + 260)
  await count(app, 2)
  e = await only(app)
  expect(e).toMatchObject({ closed: false })
  expect(e.points).toHaveLength(3)
  expect(points(e)[1].y).toBeCloseTo(points(e)[0].y, 3)
  await expect(page.locator('.point')).toHaveCount(0)

  // One point is no path. Picking another tool keeps what was drawn, and Escape during a drag only takes back that point.
  await page.keyboard.press('b')
  await clicks(app, [500, 400])
  await page.keyboard.press('Escape')
  await count(app, 2)
  await page.keyboard.press('b')
  await clicks(app, [400, 400], [500, 430])
  await app.drag(560, 380, 600, 340, false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(pen.locator('rect')).toHaveCount(2)
  await page.keyboard.press('r')
  await count(app, 3)
  expect((await only(app)).points).toHaveLength(2)
})

test('edits the points of a path, one undo step at a time', async ({ app, page }) => {
  await app.newCanvas()
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await app.tool('Pen')
  await clicks(app, [100, 100], [300, 100], [300, 300], [100, 300], [100, 100])
  await count(app, 1)
  const o = await app.origin(), v = await view(app), editor = page.getByTestId('path-editor'), read = async () => points(await only(app))
  await page.mouse.dblclick(o.x + 200, o.y + 200)
  // The double-click right after closing belongs to the pen, so wait and try again.
  await page.waitForTimeout(600)
  if (!(await editor.count())) await page.mouse.dblclick(o.x + 200, o.y + 200)
  await expect(editor.locator('.point')).toHaveCount(4)
  await expect(page.locator('[data-handle=se]')).toHaveCount(0)

  // Lines up with the path's own second point, with a guide.
  await pull(app, await handle(app, 'point:2'), { x: o.x + 303, y: o.y + 360 }, false)
  await expect(page.locator('[data-guide=line]').first()).toBeAttached()
  await page.mouse.up()
  let p = await read()
  expect(p[2].x).toBeCloseTo(p[1].x, 3)
  near(p[2], v.toBoard({ x: o.x + 300, y: o.y + 360 }), 1.5)
  near(p[0], v.toBoard({ x: o.x + 100, y: o.y + 100 }), 1.5)
  await pull(app, await handle(app, 'point:0'), { x: o.x + 20, y: o.y + 20 }, false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(await read()).toEqual(p)
  await expect(editor).toBeVisible()

  // A click on the line adds a point, and dragging the line bends it.
  await page.mouse.click(o.x + 200, o.y + 100)
  await expect(editor.locator('.point')).toHaveCount(5)
  await pull(app, { x: o.x + 100, y: o.y + 200 }, { x: o.x + 40, y: o.y + 210 })
  await expect(editor.locator('.point')).toHaveCount(5)
  p = await read()
  near(p[1], v.toBoard({ x: o.x + 200, y: o.y + 100 }), 1.5)
  const bent: PathEl = await only(app)
  expect(bent.points.map((q) => [!!q.in, !!q.out])).toEqual([[true, false], [false, false], [false, false], [false, false], [false, true]])
  near({ x: bent.x, y: 0 }, { x: v.toBoard({ x: o.x + 40, y: 0 }).x, y: 0 }, 4)

  // Smooth, then turn one handle: the other follows, unless Alt is held.
  await page.waitForTimeout(500)
  const at = await handle(app, 'point:1')
  await page.mouse.dblclick(at.x, at.y)
  await expect(page.locator('[data-handle="in:1"]')).toBeAttached()
  const before = await handle(app, 'in:1')
  await pull(app, await handle(app, 'out:1'), { x: at.x + 5, y: at.y - 60 })
  const turned = await handle(app, 'in:1')
  expect(turned.y).toBeGreaterThan(before.y + 20)
  await page.keyboard.down('Alt')
  await pull(app, await handle(app, 'out:1'), { x: at.x + 50, y: at.y - 50 })
  await page.keyboard.up('Alt')
  near(await handle(app, 'in:1'), turned)

  // Undo takes back exactly one edit at a time and stays in the editor.
  for (const n of [5, 5, 5, 5, 4, 4]) { await page.keyboard.press('ControlOrMeta+z'); await expect(editor.locator('.point')).toHaveCount(n) }
  near((await read())[2], v.toBoard({ x: o.x + 300, y: o.y + 300 }), 1.5)
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(editor).toBeVisible()
  // Keys never fall through to the whole path, and pressing elsewhere leaves.
  await page.keyboard.press('Delete')
  await count(app, 1)
  await page.mouse.click(o.x + 500, o.y + 400)
  await expect(editor).toHaveCount(0)
})

test('closes a drawing into a smooth shape that can be filled', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Draw')
  const o = await app.origin(), at = (t: number) => ({ x: o.x + 250 + 130 * Math.cos(t), y: o.y + 220 + 90 * Math.sin(t) + 20 * Math.sin(3 * t) })
  await page.mouse.move(at(0).x, at(0).y)
  await page.mouse.down()
  for (let t = 0; t < 6.2; t += 0.05) await page.mouse.move(at(t).x, at(t).y)
  await page.mouse.up()
  const drawn = await only(app)
  expect(drawn.points.length).toBeGreaterThan(60)
  // Drawing keeps its tool, so select the ink first.
  await app.tool('Select')
  await page.mouse.click(at(1).x, at(1).y)
  await page.getByRole('button', { name: 'Close shape' }).click()
  const e: PathEl = await only(app)
  expect(e).toMatchObject({ id: drawn.id, type: 'path', closed: true })
  expect(e.points.length).toBeLessThan(20)
  near({ x: e.w, y: e.h }, { x: drawn.w, y: drawn.h }, 5)
  await page.getByRole('button', { name: /^Fill color/ }).click()
  await page.getByRole('button', { name: 'Fill #ffe58a' }).click()
  await expect(page.locator('[data-type=path] path')).toHaveAttribute('fill', '#ffe58a')
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  expect(await only(app)).toEqual(drawn)
})

test('leaves the panels alone while panning and drawing on a board of 3,000 elements', async ({ app, page }) => {
  const kinds = ['cloud', 'heart', 'hexagon', 'speech-bubble', 'rect'], file = join(app.dir, 'big.board')
  writeFileSync(file, JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: Array.from({ length: 3000 }, (_, i) => ({
    id: `s${i}`, type: 'shape', shape: kinds[i % 5], x: (i % 60) * 130, y: Math.floor(i / 60) * 130, w: 100, h: 100, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000000', align: 'center'
  })) }))
  await app.openFile(file)
  await expect(page.locator('[data-element]').first()).toBeAttached()
  await page.getByLabel('Reset zoom').click()
  await page.keyboard.press('b')
  const o = await app.origin()
  await page.mouse.click(o.x + 40, o.y + 40)
  await page.evaluate(() => {
    const w = window as unknown as { changes: number }
    w.changes = 0
    const seen = new MutationObserver((list) => { w.changes += list.length })
    for (const panel of document.querySelectorAll('.layers, .inspector, .toolbar')) seen.observe(panel, { subtree: true, childList: true, attributes: true, characterData: true })
  })
  const before = (await view(app)).toBoard(o)
  for (let i = 0; i < 10; i++) { await page.mouse.move(o.x + 60 + i * 20, o.y + 90); await page.mouse.wheel(30, 40) }
  await expect.poll(async () => (await view(app)).toBoard(o).y - before.y).toBeCloseTo(400, 0)
  await expect(page.getByTestId('pen-preview').locator('.next')).toBeAttached()
  expect(await page.evaluate(() => (window as unknown as { changes: number }).changes)).toBe(0)
})

test('saves, reopens and exports curves, elbows, paths and shapes', async ({ app, page }) => {
  const base = { rotation: 0, opacity: 1, stroke: '#2f5bea', strokeWidth: 3, dash: 'solid' }, line = { ...base, type: 'line', x: 0, y: 0, w: 0, h: 0, startArrow: true, endArrow: true }
  const shape = { ...base, type: 'shape', fill: '#dbe7ff', radius: 0, text: 'Hi', fontSize: 16, color: '#1f2430', align: 'center' }
  const file = join(app.dir, 'all.board')
  writeFileSync(file, JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements: [
    { ...shape, id: 'a', shape: 'cylinder', x: 0, y: 0, w: 120, h: 140 }, { ...shape, id: 'b', shape: 'cloud', x: 400, y: 200, w: 200, h: 120, rotation: 15 },
    { ...line, id: 'c', route: 'curve', bend: { x: 0, y: 0.5 }, a: { x: 0, y: 300 }, b: { x: 200, y: 300 }, dash: 'dashed' },
    { ...line, id: 'e', route: 'elbow', a: { x: 0, y: 0 }, b: { x: 9, y: 9 }, aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: 'b', nx: 0.5, ny: 0 } },
    { ...base, id: 'p', type: 'path', x: 0, y: 460, w: 100, h: 75, closed: true, fill: '#ffe58a', points: [{ x: 0, y: 0, out: { x: 0, y: 4 / 3 } }, { x: 1, y: 0, in: { x: 1, y: 4 / 3 } }] },
    { ...base, id: 'q', type: 'path', x: 200, y: 460, w: 100, h: 50, closed: false, fill: '#ffe58a', dash: 'dotted', points: [{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 0 }] }
  ] }))
  await app.openFile(file)
  await count(app, 6)
  app.savePath = join(app.dir, 'copy.board')
  await app.menu('save-as')
  await expect(page.getByRole('tab', { name: 'copy.board' })).toBeVisible()
  const first = JSON.parse(readFileSync(app.savePath, 'utf8')).elements
  expect(first[4]).toMatchObject({ w: 100, h: 75 })
  await page.getByRole('button', { name: 'Close copy.board' }).click()
  await app.openFile(join(app.dir, 'copy.board'))
  await count(app, 6)
  app.savePath = join(app.dir, 'again.board')
  await app.menu('save-as')
  await expect(page.getByRole('tab', { name: 'again.board' })).toBeVisible()
  expect(JSON.parse(readFileSync(app.savePath, 'utf8')).elements).toEqual(first)

  const svg = (await app.exportAs('svg')).toString()
  expect(svg).not.toMatch(/marker|filter|<style|class=|NaN|undefined/)
  expect(svg.match(/<polyline /g)).toHaveLength(4)
  expect(svg).toContain('d="M0 0C0 100 100 100 100 0L0 0Z" fill="#ffe58a"')
  // What is exported is what is on screen.
  for (const id of ['c', 'e', 'p', 'q']) expect(svg).toContain(await page.locator(`[data-element=${id}] path`).first().getAttribute('d'))
  // The curve bulges 100 units below its ends and has to fit on the page.
  const [, h] = /<svg [^>]*height="([\d.]+)"/.exec(svg)!
  expect(Number(h)).toBeGreaterThan(535)
  const html = (await app.exportAs('html')).toString()
  for (const id of ['c', 'e', 'p']) expect(html).toContain(await page.locator(`[data-element=${id}] path`).first().getAttribute('d'))
  await app.exportAs('png')
  // PNG and SVG name different fonts, which moves text a little. The drawing itself is the same.
  const drawing = (s: string) => s.replace(/<text[\s\S]*?<\/text>/g, '')
  expect(drawing(app.converted.at(-1)!.svg)).toBe(drawing(svg))
})

test('the pen can draw one flowing curve through plain clicks', async ({ app, page }) => {
  await app.newCanvas()
  await app.tool('Pen')
  const line = page.getByRole('group', { name: 'Pen line' }), curved = line.getByRole('button', { name: 'Curved' }), o = await app.origin()
  await expect(line.getByRole('button', { name: 'Straight' })).toHaveAttribute('aria-pressed', 'true')
  await curved.click()
  await expect(curved).toHaveAttribute('aria-pressed', 'true')
  await clicks(app, [40, 60], [160, 200], [280, 60])
  // What is shown before the next click is what the click makes.
  await page.mouse.move(o.x + 400, o.y + 200)
  await expect(page.getByTestId('pen-preview').locator('.outline.next')).toHaveAttribute('d', /C/)
  await clicks(app, [400, 200])
  await page.keyboard.press('Enter')
  await expect(line).toHaveCount(0)
  const e: PathEl = await only(app)
  expect(e).toMatchObject({ type: 'path', closed: false })
  expect(e.points.map((p) => [!!p.in, !!p.out])).toEqual([[false, true], [true, true], [true, true], [true, false]])

  // The whole path back to straight pieces, and one point smooth again.
  const props = page.getByRole('complementary', { name: 'Properties' }), route = props.getByRole('radiogroup', { name: 'Path line' })
  await expect(props.getByRole('button', { name: 'Edit points' })).toBeVisible()
  await route.getByRole('radio', { name: 'Straight' }).click()
  expect((await only(app)).points.some((p: PathPt) => p.in || p.out)).toBe(false)
  await props.getByRole('button', { name: 'Edit points' }).click()
  const at = await handle(app, 'point:1')
  await page.mouse.click(at.x, at.y)
  await props.getByRole('button', { name: 'Make point smooth' }).click()
  expect((await only(app)).points.map((p: PathPt) => !!(p.in && p.out))).toEqual([false, true, false, false])
  await expect(props.getByRole('button', { name: 'Make point a corner' })).toBeVisible()
})

test('bends the sides of a shape, which keeps its text and what is attached to it', async ({ app, page }) => {
  const rect = (id: string, x: number, text = '') => ({ id, type: 'shape', shape: 'rect', x, y: 0, w: 160, h: 100, fill: '#dbe7ff', text, fontSize: 16, bold: false, align: 'center', color: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', rotation: 0, opacity: 1 })
  await app.openBoard([rect('a', 0, 'Hello'), rect('b', 400),
    { id: 'l', type: 'line', x: 160, y: 50, w: 240, h: 0, a: { x: 160, y: 50 }, b: { x: 400, y: 50 }, aBind: { id: 'a', nx: 1, ny: 0.5 }, bBind: { id: 'b', nx: 0, ny: 0.5 }, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, rotation: 0, opacity: 1 }])
  const read = async () => (await app.saveAs()).elements as { id: string; type: string; text?: string; groupId?: string; y: number; points?: PathPt[]; aBind?: { id: string } }[]
  const before = await read(), mid = await app.at(80, 50), top = await app.at(80, 0), up = await app.at(80, -60)
  await page.mouse.click(mid.x, mid.y)
  await page.getByRole('button', { name: 'Edit points' }).click()
  await expect(page.getByTestId('path-editor').locator('.point')).toHaveCount(4)
  await pull(app, top, up)
  const els = await read(), a = els.find((e) => e.id === 'a')!, text = els.find((e) => e.type === 'text')!
  expect(a.type).toBe('path')
  expect(a.points).toHaveLength(4)
  expect(a.y).toBeCloseTo(-60, 0)
  expect(text).toMatchObject({ text: 'Hello', groupId: a.groupId })
  expect(els.find((e) => e.id === 'l')!.aBind!.id).toBe('a')
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('path-editor')).toHaveCount(0)
  expect(await read()).toEqual(before)

  // The same from the menu.
  const other = await app.at(480, 50)
  await page.mouse.click(other.x, other.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit points' }).click()
  await expect(page.getByTestId('path-editor').locator('.point')).toHaveCount(4)
})
