import { expect, test, type Harness } from './harness'

const FRAMES = 3, EACH = 200
/** Frames side by side with many small shapes on each, a lone shape beside them, and one on a frame with a blend mode. */
const board = () => [
  ...Array.from({ length: FRAMES }, (_, f) => [
    { id: `frame-${f}`, type: 'frame', name: `Screen ${f}`, x: f * 2400, y: 0, w: 2000, h: 2000, rotation: 0, opacity: 1, fill: '#ffffff' },
    ...Array.from({ length: EACH }, (_, i) => ({
      id: `box-${f}-${i}`, type: 'shape', shape: 'rect', x: f * 2400 + 60 + (i % 20) * 95, y: 60 + Math.floor(i / 20) * 180, w: 80, h: 120, rotation: 0, opacity: 1,
      fill: '#2f5bea', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 4, text: '', fontSize: 16, color: '#111111', align: 'center', ...(f === 2 && i === 0 ? { blend: 'multiply' } : {})
    }))
  ]).flat(),
  { id: 'lone', type: 'shape', shape: 'ellipse', x: 2100, y: 500, w: 200, h: 200, rotation: 0, opacity: 1, fill: '#1e9e62', stroke: '#111111', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center' }
]
const mounted = (app: Harness) => app.page.locator('.world [data-element]')
const pictures = (app: Harness) => app.page.locator('.world .picture')

test.beforeEach(async ({ app }) => {
  await app.openBoard(board())
  await expect(mounted(app).first()).toBeAttached()
})

test('a large board seen from far is shown as pictures of its frames, and as elements up close', async ({ app }) => {
  const { page } = app
  // The frame with the blend mode stays as it is, and so does what is on no frame.
  await expect(pictures(app)).toHaveCount(2, { timeout: 20_000 })
  await expect(mounted(app)).toHaveCount(EACH + 2)
  await expect(page.locator('[data-element=lone]')).toBeAttached()
  // A picture lies where its frame is.
  const at = await app.at(0, 0), box = (await pictures(app).first().boundingBox())!
  expect(Math.abs(box.x + (box.width - 2000 * at.zoom) / 2 - at.x)).toBeLessThan(2)
  await page.getByLabel('Reset zoom').click()
  await expect(pictures(app)).toHaveCount(0)
  await expect(page.locator('[data-element^=box-]').first()).toBeAttached()
  await page.getByLabel('Zoom to fit').click()
  await expect(pictures(app)).toHaveCount(2)
})

test('a change shows at once, by hand, by undo and by an AI app', async ({ app }) => {
  const { page } = app, box = page.locator('[data-element=box-0-5]'), fill = box.locator('[fill="#ff0000"]')
  await expect(pictures(app)).toHaveCount(2, { timeout: 20_000 })
  await expect(box).toHaveCount(0)
  await app.call('update_elements', { updates: [{ ids: ['box-0-5'], fill: '#ff0000' }] })
  await expect(fill).toBeAttached({ timeout: 250 })
  await expect(pictures(app)).toHaveCount(2, { timeout: 20_000 })
  await expect(box).toHaveCount(0)
  await app.menu('undo')
  await expect(box).toBeAttached({ timeout: 250 })
  await expect(fill).toHaveCount(0)
})

test('what is in a picture can be picked and dragged like anything else', async ({ app }) => {
  const { page } = app
  await expect(pictures(app)).toHaveCount(2, { timeout: 20_000 })
  const from = await app.at(60 + 95 * 5 + 40, 120)
  await page.mouse.click(from.x, from.y)
  await expect(page.getByRole('complementary', { name: 'Layers' }).locator('[aria-selected=true]')).toHaveCount(1)
  // Picking alone changes nothing about how the board looks.
  await expect(pictures(app)).toHaveCount(2)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 6, from.y + 30, { steps: 3 })
  await expect(page.locator('[data-element=box-0-5]')).toBeAttached()
  await page.mouse.up()
  const now = (await app.saveAs()).elements.find((e: { id: string }) => e.id === 'box-0-5')
  expect(now.y).toBeGreaterThan(60)
})

test('exports do not depend on pictures', async ({ app }) => {
  await expect(pictures(app)).toHaveCount(2, { timeout: 20_000 })
  const svg = (await app.exportAs('svg')).toString()
  expect(svg.match(/#2f5bea/g)!.length).toBeGreaterThanOrEqual(FRAMES * EACH)
  expect(svg).not.toContain('blob:')
})
