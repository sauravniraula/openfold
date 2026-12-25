import type { Page } from '@playwright/test'
import { bindPoint, bounds } from '../../src/renderer/src/canvas/geometry'
import type { El, LineEl } from '../../src/renderer/src/canvas/model'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page

test.beforeEach(async ({ app: a, page: p }) => {
  app = a
  page = p
  await app.newCanvas()
})

const board = async (): Promise<El[]> => (await app.saveAs()).elements
const origin = () => app.origin()
const drag = (...a: Parameters<Harness['drag']>) => app.drag(...a)
async function dragHandle(name: string, dx: number, dy: number) {
  const b = (await page.locator(`[data-handle=${name}]`).first().boundingBox())!, o = await origin()
  const x = b.x + b.width / 2 - o.x, y = b.y + b.height / 2 - o.y
  await drag(x, y, x + dx, y + dy)
}
const click = async (x: number, y: number) => { const o = await origin(); await page.mouse.click(o.x + x, o.y + y) }
const tool = (name: string) => app.tool(name)
const press = (key: string) => page.keyboard.press(key)

function expectAttached(els: El[]) {
  const l = els.find((e) => e.type === 'line') as LineEl
  for (const [p, bind] of [[l.a, l.aBind], [l.b, l.bBind]] as const) {
    const q = bindPoint(els.find((e) => e.id === bind!.id)!, bind!)
    expect(p.x).toBeCloseTo(q.x)
    expect(p.y).toBeCloseTo(q.y)
  }
}

test('connects to the visible side of a triangle and stays there', async () => {
  await tool('Rectangle')
  await drag(0, 60, 120, 160)
  await tool('Triangle')
  await drag(300, 40, 460, 180)
  await tool('Arrow')
  await drag(118, 110, 341, 111, false)
  // The dots mark the slanted edges, not the sides of the invisible box.
  const o = await origin()
  const dots = await page.locator('.anchor').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }))
  expect(dots.map(([x, y]) => [Math.round(x - o.x), Math.round(y - o.y)])).toEqual([[380, 40], [420, 110], [380, 180], [340, 110]])
  await page.mouse.up()

  let els = await board()
  const [r, t, l] = els as [El, El, LineEl]
  expect(l.aBind?.id).toBe(r.id)
  expect(l.bBind?.id).toBe(t.id)
  expect(l.b.x).toBeCloseTo(t.x + t.w / 4)
  expectAttached(els)

  await tool('Select')
  await click(380, 150)
  await dragHandle('se', 60, 80)
  await dragHandle('rotate', 90, 50)
  els = await board()
  expect(els[1].w).toBeGreaterThan(200)
  expect(els[1].rotation).toBeGreaterThan(10)
  expectAttached(els)

  // Stretch everything together, then take it all back.
  await press('ControlOrMeta+a')
  await dragHandle('e', 90, 0)
  const wide = await board()
  expect(wide[0].w).toBeGreaterThan(els[0].w)
  expectAttached(wide)
  await press('ControlOrMeta+z')
  expect(await board()).toEqual(els)

  await click(60, 110)
  await press('Delete')
  els = await board()
  expect(els).toHaveLength(2)
  expect((els[1] as LineEl).aBind).toBeUndefined()
  expect((els[1] as LineEl).bBind?.id).toBe(els[0].id)
  await press('ControlOrMeta+z')
  expectAttached(await board())
})

test('clicks pass through the empty corners of a shape', async () => {
  await tool('Rectangle')
  await drag(0, 0, 100, 100)
  await tool('Ellipse')
  await drag(80, 80, 280, 280)
  const [rect, ellipse] = await board()
  const selected = page.getByRole('complementary', { name: 'Properties' }).locator('h2')
  await click(90, 90)
  await expect(selected).toHaveText('Rectangle')
  await click(180, 180)
  await expect(selected).toHaveText('Ellipse')
  // Dragging from that corner moves the rectangle, not the ellipse on top.
  await drag(90, 90, 90, 40)
  const [r, e] = await board()
  expect(r.y).toBeLessThan(rect.y)
  expect(e).toEqual(ellipse)
})

test('a connector leaving a frame stays attached when the frame moves', async () => {
  await tool('Frame')
  await drag(0, 0, 260, 240)
  await tool('Rectangle')
  await drag(20, 80, 100, 140)
  await tool('Ellipse')
  await drag(300, 80, 380, 140)
  await tool('Arrow')
  await drag(100, 110, 300, 110)
  expectAttached(await board())
  await tool('Select')
  await drag(60, 210, 80, 270)
  const els = await board()
  expect(els[0].type).toBe('frame')
  expect(bounds(els[1]).y).toBeGreaterThan(bounds(els[2]).y + 40)
  expectAttached(els)
})
