import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

const rect = (id: string, x: number, y: number, w: number, h: number) => ({
  id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 1, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#000', align: 'center'
})

async function open(elements: object[]) {
  await app.openBoard(elements)
  await expect(page.locator('[data-element]')).toHaveCount(elements.length)
}
/** Zooms with the buttons, one step being 25%. */
async function zoom(steps: number) {
  await page.getByLabel('Reset zoom').click()
  for (let i = 0; i < Math.abs(steps); i++) await page.getByLabel(steps > 0 ? 'Zoom in' : 'Zoom out').click()
  const z = 1.25 ** steps
  await expect(page.getByLabel('Reset zoom')).toHaveText(`${Math.round(z * 100)}%`)
  return z
}
/** Moves the real mouse near a board position and returns where it went: WebKit only reports whole screen pixels. */
async function to(x: number, y: number, steps = 5) {
  const p = await app.at(x, y), sx = Math.round(p.x), sy = Math.round(p.y)
  await page.mouse.move(sx, sy, { steps })
  return { x: x + (sx - p.x) / p.zoom, y: y + (sy - p.y) / p.zoom }
}
const live = (id: string) => page.locator(`[data-element="${id}"]`).evaluate((e) => {
  const s = (e as HTMLElement).style, [x, y] = s.transform.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number)
  return { x, y, w: parseFloat(s.width), h: parseFloat(s.height) }
})
const saved = async (): Promise<{ id: string; x: number; y: number; w: number; h: number }[]> => (await app.saveAs()).elements
const guides = (type: 'line' | 'gap') => page.locator(`[data-guide=${type}]`)
const tool = (name: string) => app.tool(name)

for (const steps of [-2, 0, 2]) {
  test(`moves, resizes and draws with snapping at ${Math.round(1.25 ** steps * 100)}%`, async () => {
    await open([rect('a', 0, 0, 100, 100), rect('b', 140, 0, 100, 100), rect('m', 300, 180, 90, 60)])
    const z = await zoom(steps)
    // The catch distance is in screen pixels, so offsets are too.
    const px = (n: number) => n / z

    const grab = await to(345, 210)
    await page.mouse.down()
    await to(280 + px(4) + 45, px(4) + 30)
    await expect(guides('gap').locator('text')).toHaveText(['40', '40'])
    await expect(guides('line')).toHaveCount(1)
    expect(await live('m')).toMatchObject({ x: 280, y: 0 })

    for (const key of ['Meta', 'Control']) {
      await page.keyboard.down(key)
      const at = await to(280 + px(5) + 45, px(5) + 30)
      await expect(page.locator('[data-guide]')).toHaveCount(0)
      const free = await live('m')
      expect(free.x).toBeCloseTo(300 + at.x - grab.x, 1)
      expect(free.y).toBeCloseTo(180 + at.y - grab.y, 1)
      await page.keyboard.up(key)
      await to(280 + px(4) + 45, px(4) + 30)
      await expect(guides('gap')).toHaveCount(2)
    }
    // Just past the catch distance one axis lets go, and only its guides disappear.
    const past = await to(280 + px(8) + 45, px(4) + 30)
    await expect(guides('gap')).toHaveCount(0)
    await expect(guides('line')).toHaveCount(1)
    expect((await live('m')).x).toBeCloseTo(300 + past.x - grab.x, 1)
    await to(280 - px(4) + 45, px(4) + 30)
    await page.mouse.up()
    await expect(page.locator('[data-guide]')).toHaveCount(0)

    const edge = await to(370, 60)
    await page.mouse.down()
    await to(400, 100 + px(4))
    await expect(guides('line')).toHaveCount(1)
    expect((await live('m')).h).toBeCloseTo(100, 3)
    await page.keyboard.down('ControlOrMeta')
    const lower = await to(400, 100 + px(3))
    await expect(guides('line')).toHaveCount(0)
    expect((await live('m')).h).toBeCloseTo(60 + lower.y - edge.y, 1)
    await page.keyboard.up('ControlOrMeta')
    await to(400, 100 - px(4))
    await page.mouse.up()

    await tool('Rectangle')
    await to(px(4), 170)
    await page.mouse.down()
    await to(240 - px(4), 230)
    await expect(guides('line')).toHaveCount(1)
    await page.mouse.up()
    await expect(page.locator('[data-guide]')).toHaveCount(0)

    const [, , m, drawn] = await saved()
    expect(m.x).toBeCloseTo(280, 6)
    expect(m.y).toBeCloseTo(0, 6)
    expect(m.h).toBeCloseTo(100, 6)
    expect(drawn.x).toBeCloseTo(0, 6)
    expect(drawn.w).toBeCloseTo(240, 6)
  })
}

test('snaps to the grid, alone or with objects, and turns off', async () => {
  await open([rect('a', 7, 7, 100, 100), rect('m', 300, 180, 90, 60)])
  await zoom(0)
  await page.getByLabel('Snap to grid').click()
  await to(345, 210)
  await page.mouse.down()
  // The top edge lines up with the other box while the left edge takes the grid.
  await to(345 + 13, 210 - 170)
  expect(await live('m')).toMatchObject({ x: 320, y: 7 })
  await expect(guides('line')).toHaveCount(1)
  await page.mouse.up()

  await page.getByLabel('Snap to objects').click()
  await to(365, 37)
  await page.mouse.down()
  await to(365, 40)
  await to(366, 41)
  expect(await live('m')).toMatchObject({ x: 320, y: 20 })
  await expect(page.locator('[data-guide]')).toHaveCount(0)
  await page.mouse.up()

  await page.getByLabel('Snap to grid').click()
  await to(365, 50)
  await page.mouse.down()
  await to(369, 53)
  const m = await live('m')
  expect(m.x).toBeCloseTo(324, 1)
  expect(m.y).toBeCloseTo(23, 1)
  await page.mouse.up()
})

test('drags among 2,000 visible boxes', async () => {
  test.slow()
  await open(Array.from({ length: 2000 }, (_, i) => rect(`r${String(i).padStart(4, '0')}`, (i % 50) * 28, Math.floor(i / 50) * 22, 20, 16)))
  // Frame times are reported, not asserted: they depend on the machine and on rendering, not only on snapping.
  const drag = async () => {
    await to(10 + 25 * 28, 8 + 20 * 22)
    await page.mouse.down()
    await page.evaluate(() => {
      const w = window as unknown as { frames: number[]; stop: boolean }
      w.frames = []; w.stop = false
      let last = performance.now()
      const tick = (t: number) => { w.frames.push(t - last); last = t; if (!w.stop) requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    await to(10 + 35 * 28, 8 + 28 * 22, 150)
    const frames = await page.evaluate(() => { const w = window as unknown as { frames: number[]; stop: boolean }; w.stop = true; return w.frames.slice(1).sort((a, b) => a - b) })
    expect((await live('r1025')).x).toBeGreaterThan(900)
    await page.mouse.up()
    await page.keyboard.press('ControlOrMeta+z')
    return `${frames.length} frames, median ${frames[frames.length >> 1].toFixed(1)} ms, p95 ${frames[Math.floor(frames.length * 0.95)].toFixed(1)} ms`
  }
  const on = await drag()
  await page.getByLabel('Snap to objects').click()
  console.log(`2,000 boxes, snapping on: ${on}; off: ${await drag()}`)
})

test('moving shows the drawing and what it lines up with, not the selection or a line through the middle', async ({ app, page }) => {
  const rect = (id: string, x: number, y: number) => ({ id, type: 'shape', shape: 'rect', x, y, w: 120, h: 80, fill: '#dbe7ff', text: '', fontSize: 16, bold: false, align: 'center', textColor: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', rotation: 0, opacity: 1 })
  await app.openBoard([rect('a', 0, 0), rect('m', 200, 150)])
  const from = await app.at(260, 190), to = await app.at(260, 42)
  await page.mouse.click(from.x, from.y)
  const outline = page.locator('.overlay > .outline'), corner = page.locator('.overlay [data-handle=nw]')
  await expect(outline).toHaveCSS('opacity', '1')
  await expect(corner).toHaveCSS('opacity', '1')
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await expect(page.locator('[data-guide=line]')).toHaveCount(2)
  await expect(outline).toHaveCSS('opacity', '0')
  await expect(corner).toHaveCSS('opacity', '0')
  await page.mouse.up()
  await expect(page.locator('[data-guide]')).toHaveCount(0)
  await expect(outline).toHaveCSS('opacity', '1')
  expect((await app.saveAs()).elements.find((e: { id: string }) => e.id === 'm')).toMatchObject({ y: 0 })
})

test('small and slim shapes still move once they are selected', async ({ app, page }) => {
  const rect = (id: string, x: number, y: number, w: number, h: number) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, fill: '#dbe7ff', text: '', fontSize: 16, bold: false, align: 'center', textColor: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 1, dash: 'solid', rotation: 0, opacity: 1 })
  await app.openBoard([rect('small', 0, 0, 13, 10), rect('flat', 100, 0, 200, 8), rect('tall', 0, 100, 8, 200)])
  await page.getByLabel('Snap to objects').click()
  for (const [x, y] of [[6.5, 5], [150, 4], [4, 150]]) {
    const p = await app.at(x, y), q = await app.at(x + 40, y + 30)
    await page.mouse.click(p.x, p.y)
    await expect(page.locator('.overlay > .outline')).toHaveCount(1)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(q.x, q.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Escape')
  }
  const size = Object.fromEntries((await app.saveAs()).elements.map((e: { id: string; x: number; y: number; w: number; h: number }) => [e.id, [e.x, e.y, e.w, e.h].map(Math.round)]))
  expect(size).toEqual({ small: [40, 30, 13, 10], flat: [140, 30, 200, 8], tall: [40, 130, 8, 200] })
})
