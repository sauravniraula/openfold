import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { bounds } from '../../src/renderer/src/canvas/geometry'
import type { El } from '../../src/renderer/src/canvas/model'
import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, y: number, w = 100, h = 60, extra: object = {}) => ({
  id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...extra
})
const frame = (id: string, x: number, y: number, w: number, h: number, extra: object = {}) => ({ id, type: 'frame', x, y, w, h, rotation: 0, opacity: 1, fill: '#ffffff', ...extra })

async function open(app: Harness, elements: object[], groups: object[] = []) {
  const path = join(app.dir, 'b.board')
  writeFileSync(path, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups, elements }))
  await app.openFile(path)
  await expect(app.page.locator('[data-element]').first()).toBeAttached()
}
/** Saves and reads the board, by element id. */
const read = async (app: Harness): Promise<Record<string, El & Record<string, unknown>>> => Object.fromEntries((await app.board()).map((e: El) => [e.id, e]))
/** Middle of an element on screen. */
async function middle(page: Page, id: string) {
  const b = (await page.locator(`[data-element="${id}"]`).boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** Drags an element by whole pixels. Boards here open at 100%. */
async function dragBy(page: Page, id: string, dx: number, dy: number, release = true) {
  const p = await middle(page, id)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x + dx / 2, p.y + dy / 2, { steps: 3 })
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 3 })
  if (release) await page.mouse.up()
}
/** Turns the selected element with its handle to an angle measured from upright. */
async function turnTo(page: Page, id: string, deg: number) {
  const c = await middle(page, id), mid = async (name: string) => { const b = (await page.locator(`[data-handle=${name}]`).first().boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  // The top side shows how far it is turned already.
  const from = await mid('rotate'), top = await mid('n'), r = Math.hypot(from.x - c.x, from.y - c.y)
  const start = Math.atan2(from.x - c.x, c.y - from.y), t = (deg * Math.PI) / 180 - Math.atan2(top.x - c.x, c.y - top.y)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(c.x + r * Math.sin(start + t / 2), c.y - r * Math.cos(start + t / 2), { steps: 4 })
  await page.mouse.move(c.x + r * Math.sin(start + t), c.y - r * Math.cos(start + t), { steps: 4 })
}

const menu = (page: Page) => page.getByRole('menu')
const labels = (page: Page) => menu(page).getByRole('menuitem').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')))
const choose = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true }).click()
const selected = (page: Page) => page.locator('[data-layer][aria-selected=true]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.layer))
async function rightClick(page: Page, id: string) {
  const p = await middle(page, id)
  await page.mouse.click(p.x, p.y, { button: 'right' })
  await expect(menu(page)).toBeVisible()
}
const EXPORTS = ['PDF', 'PNG', 'SVG', 'HTML'].map((f) => `Export selection as ${f}`)
const ORDER = ['Bring to front', 'Bring forward', 'Send backward', 'Send to back'], TURNS = ['Flip horizontally', 'Flip vertically', 'Rotate by 90°'], LINKS = ['Auto layout', 'Create component']
/** i(a b) inside o, next to c, with x outside. */
const NESTED = [{ id: 'o', name: 'Outer' }, { id: 'i', name: 'Inner', parentId: 'o' }]
const nested = () => [rect('a', 0, 0, 100, 60, { groupId: 'i' }), rect('b', 140, 0, 100, 60, { groupId: 'i' }), rect('c', 0, 120, 100, 60, { groupId: 'o' }), rect('x', 420, 0)]

test.describe('right-click menu', () => {
  test('opens for what is under the pointer and shows only what applies', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0), rect('b', 200, 0), rect('k', 400, 0, 100, 60, { locked: true })])
    await rightClick(page, 'a')
    expect(await selected(page)).toEqual(['a'])
    expect(await labels(page)).toEqual(['Cut', 'Copy', 'Copy for AI', 'Paste here', 'Duplicate', 'Delete', 'Edit points', ...LINKS, ...ORDER, ...TURNS, 'Lock', 'Hide', 'Select all', 'Zoom to selection', ...EXPORTS])
    await expect(menu(page).getByRole('menuitem', { name: 'Cut' }).locator('kbd')).toHaveText(process.platform === 'darwin' ? '⌘X' : 'Ctrl+X')
    // Another right-click moves the menu; one inside a larger selection keeps that.
    await page.keyboard.press('Escape')
    await expect(menu(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+a')
    await rightClick(page, 'b')
    expect(await selected(page)).toEqual(['b', 'a'])
    expect(await labels(page)).toContain('Group')
    await choose(page, 'Group')
    await expect(page.getByRole('treeitem', { name: 'Group' })).toBeVisible()
    // Locked elements offer to be unlocked.
    await rightClick(page, 'k')
    expect(await labels(page)).toEqual(['Copy', 'Copy for AI', 'Paste here', 'Duplicate', 'Unlock', 'Hide', 'Select all', 'Zoom to selection', ...EXPORTS])
    await choose(page, 'Unlock')
    expect((await read(app)).k.locked).toBeUndefined()
    // The empty board.
    const p = await middle(page, 'a')
    await page.mouse.click(p.x, p.y + 200, { button: 'right' })
    expect(await selected(page)).toEqual([])
    expect(await labels(page)).toEqual(['Paste here', 'Select all'])
    await choose(page, 'Select all')
    // The group counts as one.
    expect(await selected(page)).toHaveLength(2)
  })

  test('follows group selection: the whole group first, then one level further in each time', async ({ app, page }) => {
    await open(app, nested(), NESTED)
    await rightClick(page, 'a')
    expect(await selected(page)).toEqual(['o'])
    expect(await labels(page)).toContain('Ungroup')
    expect(await labels(page)).not.toContain('Group')
    await page.keyboard.press('Escape')
    const a = await middle(page, 'a')
    await page.mouse.dblclick(a.x, a.y)
    expect(await selected(page)).toEqual(['i'])
    // Sooner, it would count as a third and fourth click.
    await page.waitForTimeout(600)
    await page.mouse.dblclick(a.x, a.y)
    expect(await selected(page)).toEqual(['a'])
    await rightClick(page, 'b')
    expect(await selected(page)).toEqual(['b'])
  })

  test('closes on a click outside, scrolling, leaving the window and Escape, and stays inside the window', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0)])
    const box = (await page.getByTestId('canvas').boundingBox())!, right = box.x + box.width - 4, bottom = box.y + box.height - 4
    const ways: (() => Promise<unknown>)[] = [
      () => page.mouse.click(box.x + 20, box.y + 20), () => page.keyboard.press('Escape'), () => page.keyboard.press('Tab'),
      async () => { await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.wheel(0, 40) },
      () => page.evaluate(() => window.dispatchEvent(new Event('blur')))
    ]
    for (const [i, way] of ways.entries()) for (const [x, y] of [[right, bottom], [right, box.y + 60]]) {
      await page.mouse.click(x, y, { button: 'right' })
      await expect(menu(page), `way ${i}`).toBeVisible()
      await page.keyboard.press('ControlOrMeta+a')
      const m = (await menu(page).boundingBox())!, { width, height } = page.viewportSize()!
      expect(m.x >= 0 && m.y >= 0 && m.x + m.width <= width && m.y + m.height <= height, JSON.stringify(m)).toBe(true)
      await way()
      await expect(menu(page), `way ${i}`).toHaveCount(0)
    }
    // Keys pressed while it was open did not reach the board.
    expect(await selected(page)).toEqual([])
    // The window shrinks around the board, which can leave the element under the toolbar.
    await app.resize(1000, 420)
    await page.getByLabel('Zoom to fit').click()
    await rightClick(page, 'a')
    const m = (await menu(page).boundingBox())!
    expect(m.y >= 0 && m.y + m.height <= 420).toBe(true)
    await page.keyboard.press('End')
    await expect(menu(page).getByRole('menuitem', { name: 'Export selection as HTML' })).toBeInViewport()
  })

  test('works from the keyboard alone', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0), rect('b', 200, 0)])
    const focus = page.locator(':focus')
    const a = await middle(page, 'a')
    await page.mouse.click(a.x, a.y)
    await page.keyboard.press('Shift+F10')
    await expect(focus).toHaveText(/^Cut/)
    await page.keyboard.press('ArrowUp')
    await expect(focus).toHaveText('HTML')
    await page.keyboard.press('ArrowLeft')
    await expect(focus).toHaveText('SVG')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(focus).toHaveText(/^Copy/)
    await page.keyboard.press('d')
    await expect(focus).toHaveText(/^Duplicate/)
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-element]')).toHaveCount(3)
    // On a layer, focus goes back to the row.
    await page.locator('[data-layer=b]').focus()
    await page.keyboard.press('ContextMenu')
    await expect(page.getByRole('menu', { name: 'Layer actions' })).toBeVisible()
    expect(await selected(page)).toEqual(['b'])
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-layer=b]')).toBeFocused()
    await page.keyboard.press('ContextMenu')
    await page.keyboard.press('r')
    await page.keyboard.press('r')
    if (!(await focus.textContent())!.startsWith('Rename')) await page.keyboard.press('r')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Second')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('treeitem', { name: 'Second' })).toBeFocused()
  })

  test('cuts, copies and pastes at the pointer', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0), rect('b', 200, 0)])
    await rightClick(page, 'a')
    await choose(page, 'Copy')
    const a = await middle(page, 'a')
    const paste = async (dx: number, dy: number) => {
      await page.mouse.click(a.x + dx, a.y + dy, { button: 'right' })
      await choose(page, 'Paste here')
    }
    await paste(50, 200)
    await expect(page.locator('[data-element]')).toHaveCount(3)
    let all = Object.values(await read(app))
    expect(all[2]).toMatchObject({ x: 50, y: 200, w: 100 })
    await rightClick(page, 'b')
    await choose(page, 'Cut')
    await expect(page.locator('[data-element=b]')).toHaveCount(0)
    await paste(300, 250)
    all = Object.values(await read(app))
    expect(all).toHaveLength(3)
    expect(all[2]).toMatchObject({ x: 300, y: 250 })
    // The system clipboard was used, so the shortcut pastes the same.
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.locator('[data-element]')).toHaveCount(4)
  })

  test('leaves the menu of the web view in text fields and code editors', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0), { id: 'm', type: 'doc', kind: 'markdown', title: 'Note', content: '# A', x: 200, y: 0, w: 380, h: 320, rotation: 0, opacity: 1 }])
    await page.evaluate(() => window.addEventListener('contextmenu', (e) => { (window as never as { kept: boolean }).kept = !e.defaultPrevented }))
    const kept = async (target: ReturnType<Page['locator']>) => {
      await target.click({ button: 'right' })
      const own = await menu(page).count()
      await page.keyboard.press('Escape')
      return [await page.evaluate(() => (window as never as { kept: boolean }).kept), own]
    }
    expect(await kept(page.locator('[data-element=a]'))).toEqual([false, 1])
    expect(await kept(page.locator('[data-layer=a]'))).toEqual([false, 1])
    expect(await kept(page.getByRole('toolbar').getByRole('button').first())).toEqual([false, 0])
    await page.locator('[data-layer=a]').click()
    expect(await kept(page.getByLabel('Width', { exact: true }))).toEqual([true, 0])
    await page.locator('[data-layer=a]').dblclick()
    expect(await kept(page.getByLabel('Layer name'))).toEqual([true, 0])
    await page.locator('[data-element=m]').hover()
    await page.getByRole('button', { name: 'Edit source' }).click()
    expect(await kept(page.locator('.doc-card .cm-content'))).toEqual([true, 0])
    const a = await middle(page, 'a')
    await page.mouse.dblclick(a.x, a.y)
    expect(await kept(page.getByLabel('Element text'))).toEqual([true, 0])
  })

  test('exports the selection, hides, zooms and deletes', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0, 100, 60, { text: 'One' }), rect('b', 200, 0, 100, 60, { text: 'Two' })])
    app.savePath = join(app.dir, 'part.svg')
    await rightClick(page, 'b')
    await choose(page, 'Export selection as SVG')
    await expect.poll(() => app.exports.length).toBe(1)
    const svg = app.exports[0].data.toString()
    expect(svg).toContain('Two')
    expect(svg).not.toContain('One')
    await rightClick(page, 'b')
    await choose(page, 'Zoom to selection')
    await expect(page.getByLabel('Reset zoom')).toHaveText('400%')
    await rightClick(page, 'b')
    await choose(page, 'Hide')
    await expect(page.locator('[data-element=b]')).toHaveCount(0)
    await page.locator('[data-layer=b]').click({ button: 'right' })
    // Nothing visible to zoom to or export.
    expect(await labels(page)).toEqual(['Cut', 'Copy', 'Copy for AI', 'Duplicate', 'Delete', 'Rename', ...LINKS, ...ORDER, ...TURNS, 'Lock', 'Show', 'Select all'])
    await choose(page, 'Show')
    await rightClick(page, 'b')
    await choose(page, 'Delete')
    expect(Object.keys(await read(app))).toEqual(['a'])
  })
})

test.describe('groups', () => {
  test('are made and dissolved with buttons, and outlined while working inside', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0), rect('b', 200, 0), rect('x', 400, 200)])
    const panel = page.getByRole('complementary', { name: 'Properties' }), group = panel.getByRole('button', { name: 'Group', exact: true }), ungroup = panel.getByRole('button', { name: 'Ungroup', exact: true })
    const outline = page.locator('[data-group-outline]')
    const a = await middle(page, 'a'), b = await middle(page, 'b')
    await page.mouse.click(a.x, a.y)
    await expect(group).toHaveCount(0)
    await page.keyboard.down('Shift')
    await page.mouse.click(b.x, b.y)
    await page.keyboard.up('Shift')
    await group.click()
    await expect(group).toHaveCount(0)
    await expect(outline).toHaveCount(0)
    await page.mouse.dblclick(a.x, a.y)
    await expect(outline).toHaveCount(1)
    const o = (await outline.boundingBox())!, left = (await page.locator('[data-element=a]').boundingBox())!, right = (await page.locator('[data-element=b]').boundingBox())!
    expect(o.x).toBeLessThan(left.x)
    expect(o.x + o.width).toBeGreaterThan(right.x + right.width)
    await page.mouse.click(b.x, b.y)
    expect(await selected(page)).toEqual(['b'])
    await expect(outline).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(outline).toHaveCount(0)
    await page.mouse.click(b.x, b.y)
    await ungroup.click()
    expect(await selected(page)).toEqual(['b', 'a'])
    expect(await read(app)).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 200, y: 0 } })
    await expect(page.getByRole('treeitem', { name: 'Group' })).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByRole('treeitem', { name: 'Group' })).toHaveCount(1)
  })

  test('are dissolved one at a time from their row', async ({ app, page }) => {
    // The outer folder holds nothing but the inner one, so a selection could not tell them apart.
    await open(app, nested().filter((e) => e.id !== 'c'), NESTED)
    const row = (id: string) => page.locator(`[data-layer=${id}]`)
    await row('i').hover()
    await row('i').getByRole('button', { name: 'Ungroup' }).click()
    await expect(row('i')).toHaveCount(0)
    await expect(row('o')).toHaveCount(1)
    expect(await selected(page)).toEqual(['o'])
    await page.keyboard.press('ControlOrMeta+z')
    await row('i').click({ button: 'right' })
    await choose(page, 'Ungroup')
    await expect(row('i')).toHaveCount(0)
    await expect(row('o')).toHaveCount(1)
    await row('o').click({ button: 'right' })
    await choose(page, 'Rename')
    await page.keyboard.type('Parts')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('treeitem', { name: 'Parts' })).toBeVisible()
    await expect(row('b')).toHaveAttribute('aria-level', '2')
  })
})

test.describe('flip, rotate and match', () => {
  test('work from the panel, the keyboard and the menu, one step each', async ({ app, page }) => {
    await open(app, [
      rect('a', 0, 0, 100, 60, { shape: 'triangle', text: 'Up' }), rect('b', 300, 200, 60, 60, { rotation: 30 }),
      { id: 'l', type: 'line', a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, x: 0, y: 0, w: 0, h: 0, rotation: 0, opacity: 1, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, aBind: { id: 'a', nx: 0.5, ny: 1 }, bBind: { id: 'b', nx: 0, ny: 0.5 } }
    ])
    const was = await read(app)
    await page.keyboard.press('ControlOrMeta+a')
    await page.getByRole('button', { name: 'Flip vertically' }).click()
    const flipped = await read(app)
    expect(flipped).toMatchObject({ a: { flipY: true }, b: { rotation: 330 }, l: { aBind: { nx: 0.5, ny: 0 }, bBind: { nx: 0, ny: 0.5 } } })
    expect(flipped.a.y).toBeGreaterThan(flipped.b.y)
    // The outline is mirrored, the words are not.
    const text = page.locator('[data-element=a] text')
    expect(await page.locator('[data-element=a] polygon').evaluate((e) => (e as SVGGraphicsElement).getCTM()!.d)).toBeLessThan(0)
    expect(await text.evaluate((e) => { const m = (e as SVGGraphicsElement).getCTM()!; return m.a > 0 && m.d > 0 })).toBe(true)
    await page.keyboard.press('Shift+V')
    const back = await read(app)
    expect(back.a).toMatchObject({ x: was.a.x, y: expect.closeTo(was.a.y as number, 6) })
    await page.keyboard.press('Shift+H')
    expect((await read(app)).a.x).toBeGreaterThan(200)
    await page.keyboard.press('Shift+R')
    expect(await read(app)).toMatchObject({ a: { rotation: 90 }, b: { rotation: 60 } })
    for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z')
    expect(await read(app)).toEqual(was)
    await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
    await rightClick(page, 'a')
    await choose(page, 'Rotate by 90°')
    expect((await read(app)).a.rotation).toBe(90)
  })

  test('same width rewraps text and keeps its place', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0, 60, 60), { id: 't', type: 'text', x: 0, y: 200, w: 300, h: 27, rotation: 0, opacity: 1, text: 'one two three four five six seven', fontSize: 20, color: '#1f2430', align: 'left' }, { id: 'u', type: 'text', x: 400, y: 200, w: 60, h: 200, rotation: 0, opacity: 1, text: 'one two three four five six', fontSize: 20, color: '#1f2430', align: 'left' }])
    await page.keyboard.press('ControlOrMeta+a')
    await page.getByRole('button', { name: 'Same width' }).click()
    const now = await read(app)
    expect(now).toMatchObject({ a: { x: 0, w: 300, h: 60 }, t: { w: 300, h: 27 }, u: { x: 400, y: 200, w: 300, h: 27 } })
    await page.getByRole('button', { name: 'Same height' }).click()
    // The height of a text follows from its words.
    expect(await read(app)).toEqual(now)
    await page.keyboard.press('ControlOrMeta+z')
    expect((await read(app)).a.w).toBe(60)
  })
})

test.describe('snapping', () => {
  test('rotated elements snap by what is visible of them', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0, 200, 80), rect('r', 300, 200, 140, 60, { rotation: 30 })])
    const before = await read(app), was = bounds(before.r)
    await dragBy(page, 'r', Math.round(-was.x) + 4, 20, false)
    await expect(page.locator('[data-guide=line]').first()).toBeAttached()
    await page.mouse.up()
    expect(bounds((await read(app)).r).x).toBeCloseTo(0, 3)
  })

  test('elements snap to the middle and the edges of the frame they are in', async ({ app, page }) => {
    await open(app, [frame('f', 0, 0, 600, 420), rect('a', 37, 41, 90, 50)])
    await dragBy(page, 'a', 255 - 37 + 4, 185 - 41 - 4)
    expect(await read(app)).toMatchObject({ a: { x: 255, y: 185 } })
    await dragBy(page, 'a', 255 - 4, 185 - 4)
    expect(await read(app)).toMatchObject({ a: { x: 510, y: 370 } })
  })

  test('objects out of view do not pull', async ({ app, page }) => {
    await open(app, [rect('near', 0, 0, 200, 80), rect('far', 2, 4000, 200, 80), rect('a', 300, 200, 90, 50)])
    // Going to the first at 100% leaves the second far below the window.
    await page.locator('[data-layer=near]').click()
    await page.keyboard.press('Shift+Digit2')
    await page.keyboard.press('ControlOrMeta+0')
    await expect(page.locator('[data-element=far]')).toHaveCount(0)
    await dragBy(page, 'a', -300 + 3, 40)
    expect(await read(app)).toMatchObject({ a: { x: 0 } })
  })

  test('turning settles on neighbours’ angles and on steps of 45 degrees', async ({ app, page }) => {
    await open(app, [rect('n', 0, 0, 160, 80, { rotation: 20 }), rect('a', 400, 100, 160, 80)])
    const c = await middle(page, 'a')
    await page.mouse.click(c.x, c.y)
    await turnTo(page, 'a', 21.5)
    await expect(page.locator('[data-guide=angle]')).toHaveCount(2)
    await page.mouse.up()
    await expect(page.locator('[data-guide]')).toHaveCount(0)
    expect((await read(app)).a.rotation).toBeCloseTo(20, 6)
    // The neighbour's other side: at a right angle to it.
    await page.keyboard.press('ControlOrMeta+z')
    await turnTo(page, 'a', 108.6)
    await page.mouse.up()
    expect((await read(app)).a.rotation).toBeCloseTo(110, 6)
    await page.keyboard.press('ControlOrMeta+z')
    await turnTo(page, 'a', 46.6)
    await page.mouse.up()
    expect((await read(app)).a.rotation).toBeCloseTo(45, 6)
    await page.keyboard.press('ControlOrMeta+z')
    await turnTo(page, 'a', 46.6)
    await page.keyboard.down('ControlOrMeta')
    await expect(page.locator('[data-guide]')).toHaveCount(0)
    await page.mouse.up()
    await page.keyboard.up('ControlOrMeta')
    // Where whole pixels put it, which is not on a step.
    expect(Math.abs((await read(app)).a.rotation - 45)).toBeGreaterThan(0.5)
  })

  test('elements turned by 90 degrees snap while resizing', async ({ app, page }) => {
    await open(app, [rect('a', 0, 0, 200, 80), rect('r', 300, 200, 140, 60, { rotation: 90 })])
    const p = await middle(page, 'r')
    await page.mouse.click(p.x, p.y)
    // What is drawn spans 340..400 by 160..300. Its left side is the element's own bottom.
    const h = (await page.locator('[data-handle=s]').boundingBox())!, x = h.x + h.width / 2, y = h.y + h.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 60, y, { steps: 4 })
    await page.mouse.move(x - 136, y, { steps: 4 })
    await expect(page.locator('[data-guide=line]').first()).toBeAttached()
    await page.mouse.up()
    const b = bounds((await read(app)).r)
    expect([b.x, b.x + b.w]).toEqual([expect.closeTo(200, 3), expect.closeTo(400, 3)])
  })
})
