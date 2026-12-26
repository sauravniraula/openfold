import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

const box = (id: string, x: number, y: number, w: number, h: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, opacity: 1, fill: '#dbe7ff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more })
const BOARD = [
  box('page', 0, 0, 500, 400, { type: 'frame', fill: '#ffffff' }), box('one', 40, 40, 80, 60, { groupId: 'row' }), box('two', 160, 40, 80, 60, { groupId: 'row' }), box('three', 40, 160, 80, 60, { groupId: 'all' }), box('free', 340, 300, 80, 60)
]
const GROUPS = [{ id: 'all', name: 'All' }, { id: 'row', name: 'Row', parentId: 'all' }]
const lines = (page: Page) => page.locator('.overlay > .outline:not(.folder)')
const picked = async (app: Harness) => (await app.call('get_board')).selection.ids.sort().join()

/** Where an element is on screen. */
async function middle(page: Page, id: string) { const b = (await page.locator(`[data-element=${id}]`).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const }
/** The selection box is around these elements, and is the only line drawn. */
async function around(page: Page, ...ids: string[]) {
  await expect(lines(page)).toHaveCount(1)
  const b = (await lines(page).boundingBox())!, all = await Promise.all(ids.map(async (id) => (await page.locator(`[data-element=${id}]`).boundingBox())!))
  const near = (a: number, c: number) => expect(Math.abs(a - c)).toBeLessThan(4)
  near(b.x, Math.min(...all.map((a) => a.x))); near(b.y, Math.min(...all.map((a) => a.y)))
  near(b.x + b.width, Math.max(...all.map((a) => a.x + a.width))); near(b.y + b.height, Math.max(...all.map((a) => a.y + a.height)))
}

test('a group is one box, and double-clicks go into it one level at a time', async ({ app, page }) => {
  await app.openBoard(BOARD, GROUPS)
  const at = await middle(page, 'one')
  await page.mouse.click(...at)
  expect(await picked(app)).toBe('one,three,two')
  await around(page, 'one', 'two', 'three')
  await page.mouse.dblclick(...at)
  expect(await picked(app)).toBe('one,two')
  await around(page, 'one', 'two')
  // The group it is in is marked around it.
  await expect(page.locator('[data-group-outline]')).toHaveCount(1)
  await page.waitForTimeout(600)
  await page.mouse.dblclick(...at)
  expect(await picked(app)).toBe('one')
  await page.waitForTimeout(600)
  await page.mouse.dblclick(...at)
  await expect(page.locator('.text-editor')).toHaveCount(1)
  await page.keyboard.press('Escape')
  // A click next to it stays on that level, one outside starts over.
  await page.mouse.click(...await middle(page, 'two'))
  expect(await picked(app)).toBe('two')
  await page.mouse.click(...await middle(page, 'free'))
  await page.mouse.click(...at)
  expect(await picked(app)).toBe('one,three,two')
})

/** Clicks as someone does who does not wait, so each counts as one more of the same series. */
async function fast(page: Page, [x, y]: readonly [number, number], from: number, to = from) {
  await page.mouse.move(x, y)
  for (let n = from; n <= to; n++) { await page.mouse.down({ clickCount: n }); await page.mouse.up({ clickCount: n }) }
}

test('every quick click goes one level further in, and one too many does not start writing', async ({ app, page }) => {
  const deep = [...BOARD.filter((e) => e.id !== 'one'), box('one', 40, 40, 80, 60, { groupId: 'pair' }), box('four', 40, 110, 40, 30, { groupId: 'pair' })]
  await app.openBoard(deep, [...GROUPS, { id: 'pair', name: 'Pair', parentId: 'row' }])
  const at = await middle(page, 'one'), editor = page.locator('.text-editor')
  for (const [n, ids] of ['four,one,three,two', 'four,one,two', 'four,one', 'one', 'one'].entries()) {
    await fast(page, at, n + 1)
    expect([n + 1, await picked(app)]).toEqual([n + 1, ids])
  }
  await expect(editor).toHaveCount(0)
  // Whoever goes on clicking wants to write.
  await fast(page, at, 6)
  await expect(editor).toHaveCount(1)
  await page.keyboard.press('Escape')

  // All in one go, without a look in between.
  await page.mouse.click(...await middle(page, 'free'))
  await fast(page, at, 1, 4)
  expect(await picked(app)).toBe('one')
  // A quick series that ends in a drag moves what is selected, and goes no further in.
  await page.mouse.click(...await middle(page, 'free'))
  await fast(page, at, 1, 2)
  await page.mouse.down({ clickCount: 3 })
  await page.mouse.move(at[0] + 40, at[1] + 30, { steps: 4 })
  await page.mouse.up({ clickCount: 3 })
  expect(await picked(app)).toBe('four,one,two')
})

test('a frame is one box, however much is on it, and lets clicks through', async ({ app, page }) => {
  await app.openBoard(BOARD, GROUPS)
  const p = await app.at(450, 200)
  await page.mouse.click(p.x, p.y)
  expect(await picked(app)).toBe('page')
  await around(page, 'page')
  await app.call('select_elements', { ids: BOARD.map((e) => e.id) })
  await around(page, 'page')
  await page.mouse.click(...await middle(page, 'free'))
  expect(await picked(app)).toBe('free')
  // Things that do not belong together keep a line each, next to the box around them.
  await page.keyboard.down('Shift')
  await page.mouse.click(...await middle(page, 'one'))
  await page.keyboard.up('Shift')
  const parts = await page.locator('.overlay > path.outline').getAttribute('d')
  expect(parts!.match(/M/g)).toHaveLength(2)
})

test('a group is dragged as one, and the keyboard goes in and out', async ({ app, page }) => {
  await app.openBoard(BOARD, GROUPS)
  const [x, y] = await middle(page, 'one')
  await page.keyboard.down('Meta')
  await page.mouse.click(x, y)
  await page.keyboard.up('Meta')
  expect(await picked(app)).toBe('one')
  for (const ids of ['one,two', 'one,three,two', 'page']) { await page.keyboard.press('Shift+Enter'); expect(await picked(app)).toBe(ids) }
  await page.keyboard.press('Enter')
  expect(await picked(app)).toBe('free')
  await page.mouse.click(x, y)
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y + 60, { steps: 4 }); await page.mouse.up()
  const moved = (await app.call('read_elements', { ids: ['one', 'two', 'three'] })).elements.map((e: { x: number; y: number }) => [e.x, e.y]), [first] = moved
  expect(first).not.toEqual([40, 40])
  expect([moved[1][0] - first[0], moved[2][1] - first[1]]).toEqual([120, 120])
})
