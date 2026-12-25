import type { Page } from '@playwright/test'
import { bendPoint, bindPoint, bounds, center, union } from '../../src/renderer/src/canvas/geometry'
import type { El, LineEl, PathEl, Pt, ShapeEl } from '../../src/renderer/src/canvas/model'
import { expect, test, type Harness } from './harness'

/** Curves, elbows, pen paths, shapes and cards together with grouping, order, locks, mirroring and the panels. */
let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const base = { rotation: 0, opacity: 1 }, stroke = { stroke: '#2f5bea', strokeWidth: 2, dash: 'solid' }
const words = { text: '', fontSize: 16, color: '#1f2430', align: 'center' }
const shape = (id: string, kind: string, x: number, y: number, w: number, h: number, more: object = {}) => ({ id, type: 'shape', shape: kind, x, y, w, h, radius: 0, fill: '#dbe7ff', ...base, ...stroke, ...words, ...more })
const line = (id: string, from: object, to: object, more: object) => ({ id, type: 'line', x: 0, y: 0, w: 0, h: 0, a: { x: 0, y: 0 }, b: { x: 9, y: 9 }, aBind: from, bBind: to, startArrow: false, endArrow: true, ...base, ...stroke, ...more })
const MIX = [
  shape('cloud', 'cloud', 0, 0, 160, 100, { text: 'Sky' }),
  { id: 'doc', type: 'doc', kind: 'markdown', title: 'Plan', content: '# Plan', x: 420, y: 60, w: 240, h: 160, ...base },
  { id: 'path', type: 'path', x: 60, y: 260, w: 140, h: 100, closed: true, fill: '#ffe58a', ...base, ...stroke, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.25, y: 1 }] },
  line('curve', { id: 'cloud', nx: 0.5, ny: 1 }, { id: 'path', nx: 0.5, ny: 0 }, { route: 'curve', bend: { x: 0.1, y: 0.4 } }),
  line('elbow', { id: 'cloud', nx: 1, ny: 0.5 }, { id: 'doc', nx: 0, ny: 0.5 }, { route: 'elbow' })
]
const IDS = MIX.map((e) => e.id)

/** A new board first shows at a fixed place and then fits its content, so points on it only hold from then on. */
async function open(elements: object[]) {
  await app.openBoard(elements)
  await expect(page.locator('[data-element]')).toHaveCount(elements.length)
  await expect(page.locator('.world')).not.toHaveCSS('transform', 'matrix(1, 0, 0, 1, 400, 300)')
}
const read = async (): Promise<El[]> => (await app.saveAs()).elements
const by = (els: El[], id: string) => els.find((e) => e.id === id)!
const props = () => page.getByRole('complementary', { name: 'Properties' })
const row = (id: string) => page.locator(`[data-layer="${id}"]`)
const menu = () => page.getByRole('menu', { name: 'Canvas actions' })
const items = () => menu().getByRole('menuitem').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')))
const undoButton = () => page.getByRole('button', { name: 'Undo', exact: true })
const undo = () => page.keyboard.press('ControlOrMeta+z')
/** Right-clicks a point of the board and picks an item. */
async function choose(p: Pt, name: string) {
  const at = await app.at(p.x, p.y)
  await page.mouse.click(at.x, at.y, { button: 'right' })
  await menu().getByRole('menuitem', { name, exact: true }).click()
  await expect(menu()).toHaveCount(0)
}
/** Numbers without the noise of rounding, so boards can be compared after going there and back. */
const tidy = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'number' ? Math.round(x * 1e4) / 1e4 + 0 : x)))

/** Every connector is glued at both ends, in the file as well as in what is drawn. */
async function expectAttached(els: El[], ids = ['curve', 'elbow']) {
  for (const id of ids) {
    const l = by(els, id) as LineEl
    expect(l.aBind && l.bBind, id).toBeTruthy()
    const ends = [bindPoint(by(els, l.aBind!.id), l.aBind!), bindPoint(by(els, l.bBind!.id), l.bBind!)]
    const drawn = await page.locator(`[data-element="${id}"] path`).first().evaluate((e) => {
      const p = e as SVGPathElement, m = p.getScreenCTM()!
      return [0, p.getTotalLength()].map((t) => { const q = p.getPointAtLength(t).matrixTransform(m); return { x: q.x, y: q.y } })
    })
    for (const [i, p] of [l.a, l.b].entries()) {
      expect(Math.hypot(p.x - ends[i].x, p.y - ends[i].y), `${id} ${i} in the file`).toBeLessThan(1e-6)
      const at = await app.at(ends[i].x, ends[i].y)
      expect(Math.hypot(drawn[i].x - at.x, drawn[i].y - at.y), `${id} ${i} on screen`).toBeLessThan(1)
    }
  }
}

test('groups, orders, locks and dissolves a mix from the right-click menu, one undo step each', async () => {
  await open([...MIX, shape('x', 'rect', 420, 280, 120, 80)])
  const start = await read(), on = { x: 80, y: 50 }
  await row('cloud').click()
  for (const id of IDS.slice(1)) await row(id).click({ modifiers: ['ControlOrMeta'] })
  await expect(props().getByRole('heading', { name: '5 selected' })).toBeVisible()

  await choose(on, 'Group')
  const grouped = await read(), id = by(grouped, 'cloud').groupId
  expect(id).toBeTruthy()
  expect(grouped.map((e) => [e.id, e.groupId])).toEqual([...IDS.map((e) => [e, id]), ['x', undefined]])
  await expect(row(id!)).toHaveClass(/\bon\b/)
  // Only the folder shows as selected, not everything in it.
  for (const e of IDS) await expect(row(e)).toHaveAttribute('aria-selected', 'false')
  await expect(props().getByRole('button', { name: 'Ungroup', exact: true })).toBeVisible()

  // The whole group is selected by any of its members, and passes the rest as one.
  await page.keyboard.press('Escape')
  await choose(on, 'Bring to front')
  expect((await read()).map((e) => e.id)).toEqual(['x', ...IDS])
  await choose(on, 'Send backward')
  expect((await read()).map((e) => e.id)).toEqual([...IDS, 'x'])
  await choose(on, 'Bring forward')
  expect((await read()).map((e) => e.id)).toEqual(['x', ...IDS])

  await choose(on, 'Lock')
  expect((await read()).filter((e) => e.locked).map((e) => e.id)).toEqual(IDS)
  await expect(props().getByText('Locked. Unlock to make changes.')).toBeVisible()
  for (const [x, y] of [[80, 50], [100, 280], [540, 140]]) {
    const p = await app.at(x, y)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x + 60, p.y + 40, { steps: 4 })
    await page.mouse.up()
  }
  for (const e of IDS) expect(tidy(bounds(by(await read(), e)))).toEqual(tidy(bounds(by(start, e))))
  await row(id!).click()
  const at = await app.at(on.x, on.y)
  await page.mouse.click(at.x, at.y, { button: 'right' })
  const offered = await items()
  expect(offered).toContain('Unlock')
  for (const no of ['Group', 'Ungroup', 'Delete', 'Flip horizontally', 'Bring to front']) expect(offered).not.toContain(no)
  await menu().getByRole('menuitem', { name: 'Unlock', exact: true }).click()
  expect((await read()).some((e) => e.locked)).toBe(false)

  await choose(on, 'Ungroup')
  const loose = await read()
  expect(loose.map((e) => [e.id, e.groupId])).toEqual(['x', ...IDS].map((e) => [e, undefined]))
  await expectAttached(loose)

  // Group, front, backward, forward, lock, unlock, ungroup.
  for (let i = 0; i < 7; i++) { await expect(undoButton()).toBeEnabled(); await undo() }
  await expect(undoButton()).toBeDisabled()
  expect(await read()).toEqual(start)
  for (let i = 0; i < 7; i++) await page.keyboard.press('ControlOrMeta+Shift+z')
  expect(await read()).toEqual(loose)
})

for (const together of [false, true]) {
  test(`mirrors and turns ${together ? 'a group' : 'a selection'} of everything with its connectors attached`, async () => {
    await open(MIX)
    await page.keyboard.press('ControlOrMeta+a')
    if (together) await page.keyboard.press('ControlOrMeta+g')
    const was = await read(), c = center(union(was.map(bounds))!)
    await expectAttached(was)
    const spot = (els: El[]) => center(by(els, 'cloud')), mirror = (p: Pt) => ({ x: 2 * c.x - p.x, y: p.y })

    await choose(spot(was), 'Flip horizontally')
    const flipped = await read()
    await expectAttached(flipped)
    expect(by(flipped, 'cloud')).toMatchObject({ flipX: true, text: 'Sky' })
    expect(by(flipped, 'doc')).not.toHaveProperty('flipX')
    for (const id of ['cloud', 'doc', 'path']) expect(tidy(center(by(flipped, id)))).toEqual(tidy(mirror(center(by(was, id)))))
    expect(tidy((by(flipped, 'path') as PathEl).points.map((p) => p.x))).toEqual([1, 0, 0.75])
    // The curve bulges to the other side, and the elbow turns at the mirrored corners.
    expect(tidy(bendPoint(by(flipped, 'curve') as LineEl))).toEqual(tidy(mirror(bendPoint(by(was, 'curve') as LineEl))))
    expect(tidy((by(flipped, 'elbow') as LineEl).via)).toEqual(tidy((by(was, 'elbow') as LineEl).via!.map(mirror)))
    await choose(spot(flipped), 'Flip horizontally')
    expect(tidy(await read())).toEqual(tidy(was))

    await choose(spot(was), 'Flip vertically')
    await expectAttached(await read())
    await undo()

    for (let i = 1; i <= 4; i++) {
      await choose(spot(await read()), 'Rotate by 90°')
      const els = await read()
      await expectAttached(els)
      if (i < 4) expect(by(els, 'cloud').rotation).toBe(i * 90)
      if (i === 1) expect(tidy(bendPoint(by(els, 'curve') as LineEl))).toEqual(tidy({ x: c.x - (bendPoint(by(was, 'curve') as LineEl).y - c.y), y: c.y + (bendPoint(by(was, 'curve') as LineEl).x - c.x) }))
    }
    expect(tidy(await read())).toEqual(tidy(was))
  })
}

test('keeps connectors attached when only one end is mirrored, turned or locked', async () => {
  await open(MIX)
  const was = await read()
  await choose({ x: 80, y: 50 }, 'Flip horizontally')
  await choose({ x: 80, y: 50 }, 'Rotate by 90°')
  await page.getByLabel('Rotation').fill('30')
  await page.keyboard.press('Enter')
  let els = await read()
  expect(by(els, 'cloud')).toMatchObject({ flipX: true, rotation: 30 })
  await expectAttached(els)
  for (const id of ['doc', 'path']) expect(by(els, id)).toEqual(by(was, id))

  // With the card locked, the rest turns around it and stays connected.
  await choose({ x: 540, y: 140 }, 'Lock')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Shift+H')
  await page.keyboard.press('Shift+R')
  els = await read()
  expect(by(els, 'doc')).toEqual({ ...by(was, 'doc'), locked: true })
  await expectAttached(els)
})

test('the marquee and clicks follow a mirrored drawing', async () => {
  const hook = { type: 'path', y: 0, w: 200, h: 200, closed: false, fill: 'none', ...base, ...stroke, points: [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }] }
  await open([{ ...hook, id: 'hook', x: 0 }, shape('wedge', 'right-triangle', 300, 0, 200, 200)])
  const selected = () => page.locator('[data-layer][aria-selected=true]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.layer))
  const marquee = async (x1: number, y1: number, x2: number, y2: number) => {
    const p = await app.at(x1, y1), q = await app.at(x2, y2)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2, { steps: 3 })
    await page.mouse.move(q.x, q.y, { steps: 3 })
    await page.mouse.up()
    return selected()
  }
  const click = async (x: number, y: number) => { const p = await app.at(x, y); await page.mouse.click(p.x, p.y); return selected() }
  const LEFT = [-40, 20, 60, 120] as const, RIGHT = [140, 20, 240, 120] as const
  expect(await marquee(...LEFT)).toEqual(['hook'])
  expect(await marquee(...RIGHT)).toEqual([])
  expect(await click(330, 60)).toEqual(['wedge'])
  expect(await click(470, 60)).toEqual([])

  await row('hook').click()
  await page.keyboard.press('Shift+H')
  await row('wedge').click()
  await page.keyboard.press('Shift+H')
  expect(await marquee(...LEFT)).toEqual([])
  expect(await marquee(...RIGHT)).toEqual(['hook'])
  expect(await click(330, 60)).toEqual([])
  expect(await click(470, 60)).toEqual(['wedge'])
  // A closed shape is caught by its box, on either side.
  expect(await marquee(280, -20, 320, 40)).toEqual(['wedge'])
  // Turned as well, the hook runs along the bottom and the left.
  await row('hook').click()
  await page.keyboard.press('Shift+R')
  expect(await marquee(...RIGHT)).toEqual([])
  expect(await marquee(...LEFT)).toEqual(['hook'])
})

test('draws, mirrors, groups, saves and reopens a mix made by hand', async () => {
  await app.newCanvas()
  await app.tool('Cloud')
  await app.drag(0, 0, 150, 100)
  await page.getByRole('button', { name: 'Add Markdown document' }).click()
  await app.tool('Pen')
  const o = await app.origin()
  for (const [x, y] of [[20, 250], [130, 250], [60, 350], [20, 250]]) await page.mouse.click(o.x + x, o.y + y)
  await expect(page.locator('[data-type=path]')).toHaveCount(1)
  const [cloud, doc, path] = await read()
  const pull = async (tool: string, from: Pt, to: Pt) => {
    const p = await app.at(from.x, from.y), q = await app.at(to.x, to.y)
    await app.tool(tool)
    await app.drag(p.x - o.x, p.y - o.y, q.x - o.x, q.y - o.y)
  }
  await pull('Curve', bindPoint(cloud, { id: '', nx: 0.5, ny: 1 }), bindPoint(path, { id: '', nx: 0.5, ny: 0 }))
  await pull('Elbow', bindPoint(cloud, { id: '', nx: 1, ny: 0.5 }), bindPoint(doc, { id: '', nx: 0, ny: 0.5 }))
  const drawn = await read(), [curve, elbow] = drawn.slice(3) as LineEl[]
  expect(curve).toMatchObject({ route: 'curve', aBind: { id: cloud.id }, bBind: { id: path.id } })
  expect(elbow).toMatchObject({ route: 'elbow', aBind: { id: cloud.id }, bBind: { id: doc.id } })

  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Shift+H')
  await page.keyboard.press('Shift+R')
  await page.keyboard.press('ControlOrMeta+g')
  const saved = await app.saveAs(), file = app.savePath!, name = file.split('/').at(-1)!
  const markup = () => page.locator('[data-element]:not([data-type=doc])').evaluateAll((all) => all.map((e) => [(e as HTMLElement).dataset.element, (e as HTMLElement).style.transform, e.querySelector('svg')!.innerHTML]))
  const before = await markup()
  expect(before).toHaveLength(4)
  await page.getByRole('button', { name: `Close ${name}` }).click()
  await expect(page.locator('[data-element]')).toHaveCount(0)
  await app.openFile(file)
  await expect(page.locator('[data-element]')).toHaveCount(5)
  expect(await markup()).toEqual(before)
  const again = await app.saveAs()
  expect(again).toEqual(saved)
  expect(again.groups).toHaveLength(1)
  expect((by(again.elements, cloud.id) as ShapeEl).flipX).toBe(true)
  await expectAttached(again.elements, [curve.id, elbow.id])

  // What is exported is what is on screen, and the connectors still follow.
  const svg = (await app.exportAs('svg')).toString()
  for (const id of [curve.id, elbow.id, path.id]) expect(svg).toContain((await page.locator(`[data-element="${id}"] path`).first().getAttribute('d'))!)
  await row(cloud.id).click()
  await page.keyboard.press('Shift+ArrowUp')
  await expectAttached(await read(), [curve.id, elbow.id])
})

test('the right-click menu takes over from an open colour popover', async () => {
  await open(MIX)
  await row('curve').click()
  await props().getByRole('button', { name: /^Stroke color/ }).click()
  await props().getByLabel('Stroke hex').fill('d93a34')
  const at = await app.at(80, 50)
  await page.mouse.click(at.x, at.y, { button: 'right' })
  await expect(menu()).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Stroke color' })).toHaveCount(0)
  // Escape closes only the menu; the half-typed colour went to the curve, not to what was clicked.
  await page.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)
  await expect(row('cloud')).toHaveAttribute('aria-selected', 'true')
  const els = await read()
  expect([by(els, 'curve'), by(els, 'cloud')]).toMatchObject([{ stroke: '#d93a34' }, { stroke: '#2f5bea' }])
})

test('a selected line shows its handles, or its outline when it is locked', async () => {
  await open(MIX)
  const outline = page.locator('.overlay .outline'), handles = page.locator('.overlay [data-handle]')
  for (const [id, n] of [['curve', 3], ['elbow', 2]] as const) {
    await row(id).click()
    await expect(outline).toHaveCount(0)
    await expect(handles).toHaveCount(n)
    await props().getByRole('button', { name: 'Lock' }).click()
    await expect(handles).toHaveCount(0)
    await expect(outline).toHaveCount(1)
  }
})

for (const width of [1360, 820]) {
  test(`the properties panel fits a window of ${width} by 600`, async () => {
    const panel = () => page.locator('.inspector').evaluate((p) => ({ over: p.scrollHeight - p.clientHeight, wide: p.scrollWidth - p.clientWidth }))
    await app.resize(width, 600)
    await open([...MIX, shape('rect', 'rect', 420, 300, 100, 60), shape('mate', 'rect', 560, 300, 100, 60)])
    // In the smallest window the layers are hidden, so elements are picked on the board.
    const pick = async (id: string, modifiers: 'Shift'[] = []) => {
      const spots: Record<string, Pt> = { cloud: { x: 80, y: 50 }, doc: { x: 540, y: 140 }, path: { x: 100, y: 280 }, rect: { x: 470, y: 330 }, mate: { x: 610, y: 330 }, curve: bendPoint(by(els, 'curve') as LineEl), elbow: (by(els, 'elbow') as LineEl).a }
      const p = await app.at(spots[id].x + (id === 'elbow' ? 8 : 0), spots[id].y)
      if (modifiers.length) await page.keyboard.down('Shift')
      await page.mouse.click(p.x, p.y)
      if (modifiers.length) await page.keyboard.up('Shift')
    }
    const els = await read()
    for (const id of [...IDS, 'rect']) {
      await page.keyboard.press('Escape')
      await pick(id)
      await expect(props().getByRole('heading', { level: 2 })).toHaveText({ cloud: 'Sky', doc: 'Plan', path: 'Path', curve: 'Curved arrow', elbow: 'Elbow arrow', rect: 'Rectangle' }[id]!)
      expect(await panel(), `${id} at ${width}`).toMatchObject({ wide: 0 })
    }
    await pick('mate', ['Shift'])
    await page.keyboard.press('ControlOrMeta+g')
    await expect(props().getByRole('button', { name: 'Ungroup', exact: true })).toBeVisible()
    expect(await panel(), `group at ${width}`).toMatchObject({ wide: 0 })

    // Everything at once has more properties than room, so the panel scrolls to the last of them.
    await page.keyboard.press('ControlOrMeta+a')
    expect((await panel()).wide).toBe(0)
    await page.locator('.inspector').evaluate((p) => { p.scrollTop = p.scrollHeight })
    await expect(props().getByLabel('Opacity')).toBeInViewport({ ratio: 1 })
    // Popovers stay inside the window, also from the lowest row.
    for (const name of ['Fill', 'Stroke', 'Text']) {
      await props().getByRole('button', { name: new RegExp(`^${name} color`) }).click()
      const b = (await page.getByRole('dialog', { name: `${name} color` }).boundingBox())!
      expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= 600, JSON.stringify(b)).toBe(true)
    }
  })
}
