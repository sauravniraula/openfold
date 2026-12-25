import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

type Any = Record<string, any>
const paint = { fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', text: '', fontSize: 16, color: '#1f2430', align: 'center' }
const rect = (id: string, x: number, y: number, more: Any = {}): Any => ({ id, type: 'shape', shape: 'rect', radius: 0, x, y, w: 100, h: 80, rotation: 0, opacity: 1, ...paint, ...more })
const frame = (id: string, x: number, y: number, w: number, h: number): Any => ({ id, type: 'frame', fill: '#ffffff', x, y, w, h, rotation: 0, opacity: 1 })
const line = (id: string, a: Any, b: Any, more: Any = {}): Any => ({ id, type: 'line', a, b, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), rotation: 0, opacity: 1, stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...more })

/** Opens a board and returns with the camera at 100%. World coordinates below are relative to `origin`. */
async function open(elements: Any[]) {
  await app.openBoard(elements)
  await expect(page.locator('section:not([hidden]) [data-element]')).toHaveCount(elements.length)
}
const newCanvas = () => app.newCanvas()

const at = (x: number, y: number) => app.at(x, y)
const zoom = async () => (await at(0, 0)).zoom
async function press(x: number, y: number, x2: number, y2: number) {
  const p = await at(x, y), q = await at(x2, y2)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2, { steps: 3 })
  await page.mouse.move(q.x, q.y, { steps: 3 })
}
const drag = async (...a: Parameters<typeof press>) => { await press(...a); await page.mouse.up() }
const click = async (x: number, y: number, o: Any = {}) => { const p = await at(x, y); await page.mouse.click(p.x, p.y, o) }
const dblclick = async (x: number, y: number) => { const p = await at(x, y); await page.mouse.dblclick(p.x, p.y) }
const tool = (name: string) => app.tool(name)
const undoButton = () => page.getByRole('button', { name: 'Undo', exact: true })
const redoButton = () => page.getByRole('button', { name: 'Redo', exact: true })
const copy = (type: 'copy' | 'cut' = 'copy') => app[type]()
const paste = ({ text, svg }: { text?: string; svg?: string }) => app.paste(svg ? { file: { name: 'image.svg', type: 'image/svg+xml', content: svg } } : { text })
/** Rows that show as selected. A folder is one, whatever is in it. */
const selectedRows = () => page.locator('section:not([hidden]) [role=treeitem][aria-selected=true]').evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.layer))
const selectedCount = async () => (await selectedRows()).length

const saved = async (): Promise<Any[]> => (await app.saveAs()).elements
const byId = async () => Object.fromEntries((await saved()).map((e) => [e.id, e]))

test.describe('creating', () => {
  for (const [name, type] of [['Rectangle', 'shape'], ['Ellipse', 'shape'], ['Diamond', 'shape'], ['Triangle', 'shape'], ['Star', 'shape'], ['Frame', 'frame'], ['Sticky note', 'sticky'], ['Text', 'text']]) {
    test(`${name} by drag, reverse drag and click`, async () => {
      await newCanvas()
      for (const [a, b] of [[[0, 0], [120, 120]], [[120, 320], [0, 200]]]) {
        await tool(name)
        const o = await at(-200, -250)
        await page.mouse.move(o.x + a[0], o.y + a[1])
        await page.mouse.down()
        await page.mouse.move(o.x + b[0], o.y + b[1], { steps: 5 })
        await page.mouse.up()
        if (type === 'text' || type === 'sticky') { await page.keyboard.type('Hi'); await page.keyboard.press('Escape') }
      }
      await tool(name)
      await click(150, 0)
      if (type === 'text' || type === 'sticky') { await page.keyboard.type('Hi'); await page.keyboard.press('Escape') }
      await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const els = await saved()
      expect(els.map((e) => e.type)).toEqual([type, type, type])
      // The clicked frame is big enough to surround the first one, so it went underneath.
      if (type === 'frame') els.push(els.shift()!)
      const [p, q, c] = els
      expect([p.x, p.y, p.w]).toEqual([-200, -250, 120])
      expect([q.x, q.y, q.w]).toEqual([-200, -50, 120])
      if (type !== 'text') expect([p.h, q.h]).toEqual([120, 120])
      expect(c.w).toBeGreaterThan(10)
      expect(c.h).toBeGreaterThan(10)
    })
  }

  test('a line needs a drag; a click leaves nothing behind, not even in the history', async () => {
    await newCanvas()
    await tool('Arrow')
    await click(0, 0)
    await expect(page.locator('[data-element]')).toHaveCount(0)
    await expect(undoButton()).toBeDisabled()
    await expect(redoButton()).toBeDisabled()
    await drag(100, 100, 0, 0)
    const [l] = await saved()
    expect(l).toMatchObject({ a: { x: 100, y: 100 }, b: { x: 0, y: 0 }, x: 0, y: 0, w: 100, h: 100 })
  })

  test('a frame drawn around content goes under it and carries it along', async () => {
    await open([rect('a', 0, 0), rect('b', 400, 0)])
    await tool('Frame')
    await drag(-60, -60, 170, 150)
    let els = await saved()
    expect(els.map((e) => e.type)).toEqual(['frame', 'shape', 'shape'])
    await drag(-40, 130, -40, 230)
    els = await saved()
    expect(els.find((e) => e.id === 'a')).toMatchObject({ x: 0, y: 100 })
    expect(els.find((e) => e.id === 'b')).toMatchObject({ x: 400, y: 0 })
  })

  test('a frame drawn inside a bigger frame stays visible on top of it', async () => {
    await open([frame('big', 0, 0, 700, 500)])
    await tool('Frame')
    await drag(250, 150, 480, 350)
    expect((await saved()).map((e) => e.id === 'big')).toEqual([true, false])
  })

  test('a perfectly flat drag still leaves something you can grab', async () => {
    await newCanvas()
    await tool('Rectangle')
    await drag(0, 0, 100, 0)
    const [r] = await saved()
    expect(r.w).toBe(100)
    expect(r.h).toBeGreaterThan(0)
  })

  test('drawing keeps the points between frames', async () => {
    await newCanvas()
    await tool('Draw')
    const p = await at(0, 0)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.evaluate(({ x, y }) => {
      const root = document.querySelector('[data-testid=canvas]')!
      const ev = (k: number, more = {}) => new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 1, clientX: x + k * 5, clientY: y + (k % 2) * 10, ...more })
      root.dispatchEvent(ev(10, { coalescedEvents: Array.from({ length: 10 }, (_, k) => ev(k + 1)) }))
      // An event without coalesced samples still counts.
      root.dispatchEvent(ev(11))
    }, p)
    // Some engines have no coalesced events at all.
    await page.evaluate(({ x, y }) => {
      Object.defineProperty(PointerEvent.prototype, 'getCoalescedEvents', { value: undefined })
      document.querySelector('[data-testid=canvas]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 1, clientX: x + 60, clientY: y }))
    }, p)
    await page.mouse.up()
    const [d] = await saved()
    expect(d.points).toHaveLength(13)
    expect(d.w).toBeCloseTo(60)
  })
})

test.describe('interrupting a gesture', () => {
  const stop: Record<string, () => Promise<void>> = {
    Escape: () => page.keyboard.press('Escape'),
    undo: () => page.keyboard.press('ControlOrMeta+z'),
    'a lost pointer': () => page.evaluate(() => { document.querySelector('[data-testid=canvas]')!.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })) })
  }
  for (const [name, act] of Object.entries(stop)) {
    test(`${name} restores the board, selection and history`, async () => {
      const start = [rect('a', 0, 0), rect('b', 300, 0), line('l', { x: 0, y: 200 }, { x: 100, y: 200 })]
      await open(start)
      const cases: [string, () => Promise<void>][] = [
        ['move', () => press(50, 40, 120, 160)],
        ['duplicate', async () => { await page.keyboard.down('Alt'); await press(50, 40, 120, 160) }],
        ['create', async () => { await tool('Rectangle'); await press(150, 150, 260, 260) }],
        ['line', async () => { await tool('Arrow'); await press(150, 150, 260, 260) }],
        ['draw', async () => { await tool('Draw'); await press(150, 150, 260, 260) }],
        ['erase', async () => { await tool('Eraser'); await press(-20, 40, 350, 40) }],
        ['resize', async () => { await click(350, 40); await press(400, 80, 450, 160) }],
        ['rotate', async () => { await click(350, 40); await press(409, -9, 440, 60) }],
        ['endpoint', async () => { await click(50, 200); await press(100, 200, 180, 260) }],
        ['marquee', () => press(-50, -50, 420, 120)]
      ]
      for (const [what, begin] of cases) {
        await tool('Select')
        await click(200, 320)
        await begin()
        const before = await selectedCount()
        await act()
        // The hand is still moving; nothing may follow it any more.
        const p = await at(200, 330)
        await page.mouse.move(p.x, p.y, { steps: 3 })
        await page.keyboard.up('Alt')
        await page.mouse.up()
        await expect(page.locator('[data-element]'), what).toHaveCount(3)
        await expect(page.locator('.marquee, [data-guide]'), what).toHaveCount(0)
        await expect(undoButton(), what).toBeDisabled()
        await expect(page.getByLabel('Unsaved changes'), what).toHaveCount(0)
        if (what === 'resize' || what === 'rotate' || what === 'endpoint') expect(await selectedCount(), what).toBe(before)
        else expect(await selectedCount(), what).toBe(0)
      }
      expect(await saved()).toEqual(start)
    })
  }

  test('a button released outside the window ends the drag', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 120, 160)
    const p = await at(300, 300)
    await page.evaluate(({ x, y }) => { document.querySelector('[data-testid=canvas]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 0, clientX: x, clientY: y })) }, p)
    await page.mouse.move(p.x + 20, p.y + 20)
    expect((await byId()).a).toMatchObject({ x: 70, y: 120 })
    await page.mouse.up()
  })

  test('losing pointer capture or the tab ends a drag cleanly', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 120, 160)
    await page.evaluate(() => { document.querySelector('[data-testid=canvas]')!.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 })) })
    await expect(undoButton()).toBeDisabled()
    await page.mouse.up()
    await press(50, 40, 120, 160)
    await open([rect('z', 0, 0)])
    await page.mouse.up()
    await page.getByRole('tab').first().click()
    await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
    expect((await byId()).a).toMatchObject({ x: 0, y: 0 })
  })

  test('the menu undo during a drag leaves no change outside the history', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 120, 160)
    await app.menu('undo')
    await expect(undoButton()).toBeDisabled()
    const p = await at(300, 300)
    await page.mouse.move(p.x, p.y, { steps: 3 })
    await page.mouse.up()
    await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
    expect((await byId()).a).toMatchObject({ x: 0, y: 0 })
  })

  test('commands wait until the gesture is over', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 120, 160)
    for (const k of ['Delete', 'r', 'ArrowLeft', 'ControlOrMeta+d', 'ControlOrMeta+a']) await page.keyboard.press(k)
    await page.mouse.up()
    expect(await saved()).toMatchObject([{ id: 'a', x: 70, y: 120 }])
    await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })

  test('pressing a handle without dragging keeps the redo history', async () => {
    await open([rect('a', 0, 0)])
    await drag(50, 40, 120, 160)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(redoButton()).toBeEnabled()
    await click(100, 80)
    await click(50, -22)
    await expect(redoButton()).toBeEnabled()
  })
})

test.describe('modifiers', () => {
  test('alt can be pressed and released during a drag', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 250, 240)
    await page.keyboard.down('Alt')
    await expect(page.locator('[data-element]')).toHaveCount(2)
    await page.keyboard.up('Alt')
    await expect(page.locator('[data-element]')).toHaveCount(1)
    await page.keyboard.down('Alt')
    await page.mouse.up()
    await page.keyboard.up('Alt')
    const [a, b] = await saved()
    expect(a).toMatchObject({ id: 'a', x: 0, y: 0 })
    expect(b).toMatchObject({ x: 200, y: 200, w: 100 })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('[data-element]')).toHaveCount(1)
    await expect(undoButton()).toBeDisabled()
  })

  test('shift squares a new shape and constrains a move, without waiting for the pointer', async () => {
    await open([rect('a', 0, 0)])
    await tool('Ellipse')
    await press(150, 150, 280, 210)
    await page.keyboard.down('Shift')
    await page.mouse.up()
    await press(50, 40, 200, 55)
    await page.mouse.up()
    await page.keyboard.up('Shift')
    const [a, e] = await saved()
    expect([e.w, e.h]).toEqual([130, 130])
    expect(a).toMatchObject({ x: 150, y: 0 })
  })

  test('Cmd/Ctrl skips snapping', async () => {
    await open([rect('a', 0, 0), rect('b', 300, 0)])
    await press(350, 40, 350, 43)
    await page.mouse.up()
    expect((await byId()).b.y).toBe(0)
    await page.keyboard.down('ControlOrMeta')
    await press(350, 40, 350, 44)
    await page.mouse.up()
    await page.keyboard.up('ControlOrMeta')
    expect((await byId()).b.y).toBe(4)
  })

  test('alt resizes from the centre and shift keeps the ratio', async () => {
    await open([rect('a', 0, 0)])
    await click(50, 40)
    await page.keyboard.down('Alt')
    await drag(100, 80, 130, 120)
    await page.keyboard.up('Alt')
    expect((await byId()).a).toMatchObject({ x: -30, y: -40, w: 160, h: 160 })
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.down('Shift')
    await drag(100, 80, 200, 100)
    await page.keyboard.up('Shift')
    expect((await byId()).a).toMatchObject({ x: 0, y: 0, w: 200, h: 160 })
  })

  test('text scales from a corner and rewraps from a side, keeping the opposite edge', async () => {
    const text = { id: 't', type: 'text', text: 'Several words that can wrap', fontSize: 20, color: '#1f2430', align: 'left', x: 0, y: 0, w: 270, h: 27, rotation: 0, opacity: 1 }
    await open([text])
    await click(20, 14)
    await expect(page.locator('[data-handle=n], [data-handle=s]')).toHaveCount(0)
    await page.keyboard.down('ControlOrMeta')
    await drag(0, 0, -270, -27)
    let { t } = await byId()
    expect(t.fontSize).toBe(40)
    expect(t.y + t.h).toBeCloseTo(27)
    expect(t.x + t.w).toBeCloseTo(270)
    await page.keyboard.press('ControlOrMeta+z')
    await drag(270, 13.5, 130, 13.5)
    await page.keyboard.up('ControlOrMeta')
    ;({ t } = await byId())
    expect(t).toMatchObject({ x: 0, y: 0, w: 130, fontSize: 20 })
    expect(t.h).toBeGreaterThan(50)
  })

  test('grabbing a handle off its centre does not make the element jump', async () => {
    await open([rect('a', 0, 0)])
    await click(50, 40)
    await page.keyboard.down('ControlOrMeta')
    await drag(103, 83, 143, 123)
    await page.keyboard.up('ControlOrMeta')
    expect((await byId()).a).toMatchObject({ w: 140, h: 120 })
  })
})

test.describe('selecting', () => {
  test('marquee and shift-click treat groups as one', async () => {
    await open([rect('a', 0, 0, { groupId: 'g' }), rect('b', 150, 0, { groupId: 'g' }), rect('c', 300, 0), rect('d', 450, 0, { locked: true })])
    await drag(-30, -30, 40, 40)
    expect(await selectedRows()).toEqual(['g'])
    await page.keyboard.down('Shift')
    await click(350, 40)
    expect(await selectedRows()).toEqual(['c', 'g'])
    await click(200, 40)
    expect(await selectedRows()).toEqual(['c'])
    await drag(-30, 120, 190, 60)
    expect(await selectedRows()).toEqual(['c', 'g'])
    await page.keyboard.up('Shift')
    await drag(-30, 150, 600, -30)
    expect(await selectedRows()).toEqual(['c', 'g'])
    // A plain click on empty space clears, and so does a click on something locked.
    await click(500, 40)
    expect(await selectedCount()).toBe(0)
  })

  test('shift-dragging a selected element moves it, shift-clicking deselects it', async () => {
    await open([rect('a', 0, 0), rect('b', 300, 200)])
    await click(50, 40)
    await page.keyboard.down('Shift')
    await drag(50, 40, 50, 140)
    expect(await selectedCount()).toBe(1)
    await click(50, 140)
    expect(await selectedCount()).toBe(0)
    await page.keyboard.up('Shift')
    expect((await byId()).a).toMatchObject({ x: 0, y: 100 })
  })

  test('double-click reaches into a group, then edits, and clicks stay inside', async () => {
    await open([rect('a', 0, 0, { groupId: 'g' }), rect('b', 150, 0, { groupId: 'g' }), rect('c', 0, 200)])
    await dblclick(50, 40)
    expect(await selectedCount()).toBe(1)
    await expect(page.getByLabel('Element text')).toHaveCount(0)
    await click(200, 40)
    expect(await selectedCount()).toBe(1)
    await dblclick(200, 40)
    await page.keyboard.type('Inside')
    await page.keyboard.press('Escape')
    expect((await byId()).b.text).toBe('Inside')
    // Leaving the group makes it one thing again.
    await click(50, 240)
    await click(50, 40)
    expect(await selectedRows()).toEqual(['g'])
  })

  test('an unfilled shape can be picked by its border without covering what is inside it', async () => {
    await open([rect('in', 50, 50), rect('out', 0, 0, { w: 300, h: 200, fill: 'none' })])
    await drag(100, 90, 120, 90)
    let els = await byId()
    expect(els.in.x).toBe(70)
    expect(els.out.x).toBe(0)
    await tool('Eraser')
    await drag(110, 80, 130, 100)
    els = await byId()
    expect(Object.keys(els)).toEqual(['out'])
    await page.keyboard.press('ControlOrMeta+z')
    await tool('Eraser')
    await drag(-20, 150, 20, 150)
    expect(Object.keys(await byId())).toEqual(['in'])
  })

  test('handles of a mixed selection belong to what can change', async () => {
    await open([rect('a', 0, 0), rect('locked', 300, 200, { locked: true })])
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.down('Shift')
    await page.getByRole('treeitem', { name: 'Rectangle' }).first().click()
    await page.keyboard.up('Shift')
    expect(await selectedCount()).toBe(2)
    await page.keyboard.down('ControlOrMeta')
    await drag(100, 80, 150, 120)
    await page.keyboard.up('ControlOrMeta')
    const els = await byId()
    expect(els.a).toMatchObject({ w: 150, h: 120 })
    expect(els.locked).toMatchObject({ x: 300, y: 200, w: 100, h: 80 })
  })
})

test.describe('moving, rotating, erasing', () => {
  test('a frame moves and rotates with its contents; connectors stay glued', async () => {
    await open([
      frame('f', 0, 0, 300, 200), rect('in', 50, 50), rect('out', 450, 50),
      line('l', { x: 150, y: 90 }, { x: 450, y: 90 }, { aBind: { id: 'in', nx: 1, ny: 0.5 }, bBind: { id: 'out', nx: 0, ny: 0.5 } })
    ])
    await page.keyboard.down('ControlOrMeta')
    await drag(20, 180, 20, 230)
    await page.keyboard.up('ControlOrMeta')
    let els = await byId()
    expect(els.f).toMatchObject({ x: 0, y: 50 })
    expect(els.in).toMatchObject({ x: 50, y: 100 })
    expect(els.l).toMatchObject({ a: { x: 150, y: 140 }, b: { x: 450, y: 90 }, aBind: { id: 'in' }, bBind: { id: 'out' } })
    // Rotate a quarter turn around the frame's centre (150, 150), from just outside a corner.
    await drag(309, 41, 259, 309)
    els = await byId()
    expect(els.f.rotation).toBeCloseTo(90)
    expect(els.in.rotation).toBeCloseTo(90)
    expect([els.in.x + 50, els.in.y + 40]).toEqual([expect.closeTo(160), expect.closeTo(100)])
  })

  test('several elements rotate around their shared centre', async () => {
    await open([rect('a', 0, 0), rect('b', 200, 0)])
    await page.keyboard.press('ControlOrMeta+a')
    await drag(309, -9, 199, 199)
    const { a, b } = await byId()
    expect([a.rotation, b.rotation]).toEqual([expect.closeTo(90), expect.closeTo(90)])
    expect([a.x + 50, a.y + 40]).toEqual([expect.closeTo(150), expect.closeTo(-60)])
    expect([b.x + 50, b.y + 40]).toEqual([expect.closeTo(150), expect.closeTo(140)])
  })

  test('the eraser is one undo step and skips frames and locked elements', async () => {
    await open([frame('f', -20, -20, 700, 160), rect('a', 0, 0), rect('b', 200, 0, { locked: true }), rect('c', 400, 0)])
    await page.keyboard.press('ControlOrMeta+a')
    await tool('Eraser')
    await drag(-10, 40, 600, 40)
    expect((await saved()).map((e) => e.id)).toEqual(['f', 'b'])
    expect(await selectedCount()).toBe(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('[data-element]')).toHaveCount(4)
    await expect(undoButton()).toBeDisabled()
  })

  test('a drag that ends where it began is not a change', async () => {
    await open([rect('a', 0, 0)])
    await press(50, 40, 250, 240)
    const p = await at(50, 40)
    await page.mouse.move(p.x, p.y)
    await page.mouse.up()
    await expect(undoButton()).toBeDisabled()
    await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)
  })
})

test.describe('camera', () => {
  test('space, middle mouse and the hand tool pan without touching elements', async () => {
    await open([rect('a', 0, 0)])
    const start = await at(0, 0)
    const pan = async (button: 'left' | 'middle') => {
      const p = await at(50, 40)
      await page.mouse.move(p.x, p.y)
      await page.mouse.down({ button })
      await page.mouse.move(p.x + 40, p.y + 30, { steps: 4 })
      await page.mouse.up({ button })
    }
    await page.keyboard.down('Space')
    await pan('left')
    await page.keyboard.up('Space')
    await pan('middle')
    await page.keyboard.press('h')
    await pan('left')
    const end = await at(0, 0)
    expect([end.x - start.x, end.y - start.y]).toEqual([120, 90])
    await expect(undoButton()).toBeDisabled()
    await page.keyboard.press('v')
    await drag(50, 40, 90, 40)
    expect((await byId()).a.x).toBe(40)
  })

  test('space still pans after a toolbar button was clicked', async () => {
    await open([rect('a', 0, 0)])
    await page.getByLabel('Snap to grid').click()
    await page.keyboard.down('Space')
    await expect(page.getByTestId('canvas')).toHaveCSS('cursor', 'grab')
    await page.keyboard.up('Space')
    await expect(page.getByLabel('Snap to grid')).toHaveAttribute('aria-pressed', 'true')
    // Reached with the keyboard, the same button is pressed by Space.
    await page.getByLabel('Snap to objects').focus()
    await page.keyboard.press(app.nextControl)
    await expect(page.getByLabel('Snap to grid')).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.getByLabel('Snap to grid')).toHaveAttribute('aria-pressed', 'false')
  })

  test('pinch and Ctrl+wheel zoom around the cursor; plain wheel pans', async () => {
    await open([rect('a', 0, 0)])
    const p = await at(80, 60)
    for (const dy of [-20, -20, 35, -50]) {
      await page.evaluate(({ p, dy }) => { document.querySelector('[data-element]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: dy, clientX: p.x, clientY: p.y })) }, { p, dy })
      const q = await at(80, 60)
      expect([q.x, q.y]).toEqual([expect.closeTo(p.x), expect.closeTo(p.y)])
    }
    expect(await zoom()).toBeCloseTo(Math.exp(0.55))
    const before = await at(0, 0)
    await page.mouse.move(p.x, p.y)
    await page.mouse.wheel(30, -20)
    await expect.poll(async () => { const q = await at(0, 0); return [Math.round(q.x - before.x), Math.round(q.y - before.y)] }).toEqual([-30, 20])
  })

  test('a WebKit pinch zooms around the cursor once, even if wheel events come along', async () => {
    await open([rect('a', 0, 0)])
    const p = await at(80, 60)
    const send = (type: string, scale: number, x = p.x) => page.evaluate(({ type, scale, x, y }) => {
      const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: x, clientY: y }), el = document.querySelector('[data-element]')!
      el.dispatchEvent(e)
      if (type === 'gesturechange') el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -30, clientX: x, clientY: y }))
      return e.defaultPrevented
    }, { type, scale, x, y: p.y })
    expect(await send('gesturestart', 1)).toBe(true)
    expect(await send('gesturechange', 1.5)).toBe(true)
    await send('gesturechange', 2)
    await send('gestureend', 2)
    expect(await zoom()).toBeCloseTo(2)
    const q = await at(80, 60)
    expect([q.x, q.y]).toEqual([expect.closeTo(p.x), expect.closeTo(p.y)])
    // A second pinch continues from there, and Ctrl+wheel works again.
    await send('gesturestart', 1)
    await send('gesturechange', 0.5)
    await send('gestureend', 0.5)
    expect(await zoom()).toBeCloseTo(1)
    await page.evaluate(() => { document.querySelector('[data-element]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -50 })) })
    expect(await zoom()).toBeCloseTo(Math.exp(0.5))
  })

  test('scrolling while dragging keeps the element under the pointer', async () => {
    await open([rect('a', 0, 0)])
    await page.keyboard.down('ControlOrMeta')
    await press(50, 40, 90, 60)
    await page.keyboard.up('ControlOrMeta')
    await page.mouse.wheel(500, 300)
    await expect.poll(() => page.locator('[data-element=a]').evaluate((e) => (e as HTMLElement).style.transform)).toContain('translate(540px, 320px)')
    await page.mouse.up()
    expect((await byId()).a).toMatchObject({ x: 540, y: 320 })
  })

  test('the wheel scrolls an active card and pans over an inactive one', async () => {
    const content = Array.from({ length: 80 }, (_, i) => `Line ${i}`).join('\n\n')
    await open([{ id: 'd', type: 'doc', kind: 'markdown', title: 'Doc', content, x: 0, y: 0, w: 320, h: 240, rotation: 0, opacity: 1 }])
    const start = await at(0, 0), p = await at(160, 140)
    await page.mouse.move(p.x, p.y)
    await page.mouse.wheel(0, 50)
    await expect.poll(async () => Math.round((await at(0, 0)).y - start.y)).toBe(-50)
    const q = await at(160, 140)
    await page.mouse.dblclick(q.x, q.y)
    const scroller = page.locator('.cm-scroller')
    await expect(scroller).toBeVisible()
    await page.mouse.wheel(0, 60)
    await expect.poll(() => scroller.evaluate((e) => e.scrollTop)).toBeGreaterThan(0)
    expect(Math.round((await at(0, 0)).y - start.y)).toBe(-50)
  })

  test('editing something off screen moves the camera, not the page', async () => {
    await open([rect('a', 0, 0)])
    await click(50, 40)
    await page.mouse.wheel(-1500, 0)
    await expect.poll(async () => (await at(0, 0)).x).toBeGreaterThan(1500)
    await page.keyboard.press('Enter')
    await page.keyboard.type('x')
    await expect(page.getByLabel('Element text')).toBeInViewport()
    expect(await page.getByTestId('canvas').evaluate((e) => [e.scrollLeft, e.scrollTop])).toEqual([0, 0])
    const el = (await page.locator('[data-element=a]').boundingBox())!, w = await at(0, 0)
    expect(Math.abs(el.x - w.x)).toBeLessThan(2)
  })
})

test.describe('keyboard', () => {
  test('shortcuts stay out of the way while typing and on hidden tabs', async () => {
    await open([rect('a', 0, 0)])
    await dblclick(50, 40)
    await page.keyboard.type('rove h')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Escape')
    expect((await byId()).a.text).toBe('rove ')
    await page.getByRole('treeitem').dblclick()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Vase')
    await page.keyboard.press('Enter')
    expect(await saved()).toMatchObject([{ name: 'Vase' }])

    await click(50, 40)
    await open([rect('z', 0, 0)])
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Delete')
    await expect(page.locator('section:not([hidden]) [data-element]')).toHaveCount(0)
    await expect(page.locator('section[hidden] [data-element=a]')).toHaveCount(1)
  })

  test('shortcuts work again right after using the properties', async () => {
    await open([rect('a', 0, 0)])
    await click(50, 40)
    await page.getByLabel('Opacity').fill('60')
    await page.keyboard.press('Enter')
    await page.getByRole('radio', { name: 'Dashed' }).click()
    expect((await byId()).a).toMatchObject({ opacity: 0.6, dash: 'dashed' })
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(undoButton()).toBeDisabled()
    await page.keyboard.press('Delete')
    await expect(page.locator('[data-element]')).toHaveCount(0)
  })
})

test.describe('clipboard and files', () => {
  test('copies, cuts and pastes elements, text and images', async () => {
    await open([rect('a', 0, 0)])
    await click(50, 40)
    const copied = (await copy())!
    const p = await at(250, 240)
    await page.mouse.move(p.x, p.y)
    // The board scrolls under a resting pointer; the paste belongs where the pointer is now.
    await page.mouse.wheel(100, 0)
    await expect.poll(async () => Math.round((await at(250, 240)).x - p.x)).toBe(-100)
    await paste({ text: copied })
    await expect(page.locator('[data-element]')).toHaveCount(2)
    expect((await saved())[1]).toMatchObject({ x: 300, y: 200, w: 100 })
    expect(await copy('cut')).toContain('canvas-clipboard')
    await expect(page.locator('[data-element]')).toHaveCount(1)

    await paste({ text: 'two\r\nlines\r\n' })
    await expect(page.locator('[data-type=text]')).toHaveCount(1)
    const text = (await saved())[1]
    expect(text.text).toBe('two\nlines')
    expect(text.h).toBe(Math.ceil(2 * 18 * 1.35))

    await paste({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"/>' })
    await expect(page.locator('[data-type=image]')).toHaveCount(1)
  })

  test('text selected in a document does not hijack copying an element', async () => {
    await open([rect('a', 0, 0), { id: 'd', type: 'doc', kind: 'markdown', title: 'Doc', content: 'Some words', x: 200, y: 0, w: 320, h: 240, rotation: 0, opacity: 1 }])
    await page.locator('.markdown-body, .doc-scroll').first().evaluate((e) => getSelection()!.selectAllChildren(e))
    await click(50, 40)
    expect(await copy()).toContain('canvas-clipboard')
  })

  test('drops files where they land and explains the ones it cannot place', async () => {
    await newCanvas()
    await tool('Rectangle')
    const p = await at(100, 50)
    await app.drop(p,
      { name: 'note.md', content: '# Dropped', type: 'text/markdown' },
      { name: 'pic.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"/>', type: 'image/svg+xml' },
      // Files built from native paths have no type.
      { name: 'untyped.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>' },
      { name: 'data.bin', content: 'x' })
    await expect(page.locator('[data-element]')).toHaveCount(3)
    await expect(page.getByRole('status')).toContainText('data.bin')
    const [d, i, u] = await saved()
    expect(u).toMatchObject({ type: 'image', w: 30, h: 20 })
    expect(u.src).toMatch(/^data:image\/svg\+xml/)
    expect(d).toMatchObject({ type: 'doc', kind: 'markdown', title: 'note.md', content: '# Dropped' })
    expect([d.x + d.w / 2, d.y + d.h / 2]).toEqual([100, 50])
    expect(i).toMatchObject({ type: 'image', w: 60, h: 40 })
    // What was dropped is selected and ready to move.
    await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})
