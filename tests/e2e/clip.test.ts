import { expect, test, type Harness } from './harness'

/** A red and a blue half, 40 by 20, as an SVG picture. */
const PICTURE = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="20" height="20" fill="#ff0000"/><rect x="20" width="20" height="20" fill="#0000ff"/></svg>').toString('base64')}`
const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#00ff00', stroke: '#00ff00', strokeWidth: 0, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const frame = (more: object = {}) => ({ id: 'f', type: 'frame', x: 0, y: 0, w: 200, h: 150, rotation: 0, opacity: 1, fill: '#ffffff', ...more })
const image = (more: object = {}) => ({ id: 'i', type: 'image', x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1, src: PICTURE, ...more })
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const click = async (app: Harness, x: number, y: number) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
/** The colour on screen at a place on the board. */
async function colorAt(app: Harness, x: number, y: number) {
  const p = await app.at(x, y), png = (await app.page.screenshot({ clip: { x: p.x - 1, y: p.y - 1, width: 2, height: 2 } })).toString('base64')
  return app.page.evaluate(async (png) => {
    const m = new Image(); m.src = `data:image/png;base64,${png}`; await m.decode()
    const c = document.createElement('canvas').getContext('2d')!; c.drawImage(m, 0, 0)
    return [...c.getImageData(1, 1, 1, 1).data.slice(0, 3)].map((v) => (v > 200 ? 'f' : v < 55 ? '0' : '-')).join('')
  }, png)
}

test('a frame clips its content on screen, for the pointer and in files', async ({ app, page }) => {
  await app.openBoard([frame(), rect('a', 140, 40)])
  await click(app, 0, 100)
  expect(await colorAt(app, 220, 70)).toBe('0f0')
  const clip = props(app).getByRole('button', { name: 'Clip content' })
  await clip.click()
  await expect(clip).toHaveAttribute('aria-pressed', 'true')
  await click(app, 500, 300)
  expect([await colorAt(app, 180, 70), await colorAt(app, 220, 70)]).toEqual(['0f0', 'fff'])
  // What does not show cannot be clicked.
  await click(app, 220, 70)
  await expect(page.locator('[role=treeitem][aria-selected=true]')).toHaveCount(0)
  await click(app, 180, 70)
  await expect(page.locator('[role=treeitem][aria-selected=true]')).toHaveCount(1)
  // A frame is no mask, so there is none to remove.
  const p = await app.at(180, 70)
  await page.mouse.click(p.x, p.y, { button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Remove mask' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  for (const format of ['svg', 'html'] as const) expect((await app.exportAs(format)).toString(), format).toMatch(format === 'svg' ? /<clipPath id="mask-/ : /clip-path:path\(/)
  // The picture ends where the frame does, with its margin of 32 on both sides.
  await app.exportAs('png')
  expect(Number(/width="(\d+)/.exec(app.converted.at(-1)!.svg)![1])).toBe(264)
})

test('a picture fills its box, fits into it or is cropped, and stays whole', async ({ app }) => {
  await app.openBoard([image()])
  const at = async () => [await colorAt(app, 10, 50), await colorAt(app, 45, 50), await colorAt(app, 55, 50), await colorAt(app, 50, 10)]
  const fit = props(app).getByLabel('Image fit'), saved = async () => (await app.saveAs()).elements[0]
  const see = async (option: string) => { await click(app, 50, 50); await fit.selectOption(option); if (option === 'Crop') await expect(props(app).getByLabel('Crop zoom')).toBeVisible(); const e = await saved(); await click(app, 500, 300); return e }
  await see('Fit')
  // Twice as wide as high, so there is space above it.
  expect((await at())[3]).toBe('fff')
  expect((await at()).slice(0, 3)).toEqual(['f00', 'f00', '00f'])
  await see('Fill')
  expect((await at()).slice(0, 3)).toEqual(['f00', 'f00', '00f'])
  expect(['f00', '00f', '-0-']).toContain((await at())[3])
  expect(await see('Crop')).toMatchObject({ crop: { x: 0.25, y: 0, w: 0.5, h: 1 }, src: PICTURE })
  expect((await at()).slice(0, 3)).toEqual(['f00', 'f00', '00f'])
  await click(app, 50, 50)
  await props(app).getByLabel('Crop X').fill('100')
  await props(app).getByLabel('Crop X').press('Enter')
  await click(app, 500, 300)
  expect((await at()).slice(0, 3)).toEqual(['00f', '00f', '00f'])
  await click(app, 50, 50)
  await props(app).getByLabel('Crop zoom').fill('200')
  await props(app).getByLabel('Crop zoom').press('Enter')
  expect((await saved()).crop).toEqual({ x: 0.625, y: 0.25, w: 0.25, h: 0.5 })
  const e = await see('Stretch')
  expect(e).not.toHaveProperty('crop')
  expect(e.src).toBe(PICTURE)
})

test('an app can clip frames and crop pictures', async ({ app }) => {
  await app.openBoard([frame({ x: 600 }), image(), image({ id: 'j', x: 200 })])
  const read = async (id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0], set = (f: object, id = 'i') => app.call('update_elements', { updates: [{ ids: [id], ...f }] })
  await set({ clip_content: true }, 'f')
  expect((await read('f')).clip_content).toBe(true)
  expect(await read('i')).toMatchObject({ image_fit: 'stretch' })
  await set({ image_fit: 'crop' })
  expect(await read('i')).toMatchObject({ image_fit: 'crop', crop: { x: 0.25, y: 0, width: 0.5, height: 1 } })
  await set({ crop: { x: 0, y: 0, width: 0.5, height: 1 } })
  expect((await set({ ...{ image_fit: 'crop' }, crop: (await read('i')).crop })).count).toBe(0)
  expect(await read('i')).toMatchObject({ crop: { x: 0 } })
  await set({ image_fit: 'fill' }, 'j')
  expect(await read('j')).not.toHaveProperty('crop')
  const { created: [{ id }] } = await app.call('create_elements', { elements: [{ type: 'image', x: 0, y: 300, width: 50, height: 50, src: PICTURE, image_fit: 'crop' }] })
  expect(await read(id)).toMatchObject({ width: 50, height: 50, crop: { width: 0.5, height: 1 } })
  await expect(set({ image_fit: 'fit', crop: { x: 0, y: 0, width: 1, height: 1 } })).rejects.toThrow('needs image_fit "crop"')
  await expect(set({ crop: { x: 0.8, y: 0, width: 0.5, height: 1 } })).rejects.toThrow('reaches past the picture')
  await expect(set({ image_fit: 'fill' }, 'f')).rejects.toThrow('does not apply')
})
