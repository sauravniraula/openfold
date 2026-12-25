import { expect, test, type Harness } from './harness'

const rect = (id: string, x: number, more: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y: 0, w: 100, h: 60, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#111111', align: 'center', ...more })
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const click = async (app: Harness, x: number, y: number) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const type = async (app: Harness, label: string, value: string) => { const f = props(app).getByLabel(label, { exact: true }); await f.fill(value); await f.press('Enter') }
const choose = (app: Harness, label: string, name: string) => props(app).getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name }).click()
const by = async (app: Harness) => Object.fromEntries((await app.saveAs()).elements.map((e: { id: string }) => [e.id, e]))

test('a box gets a width for each side and more strokes', async ({ app }) => {
  await app.openBoard([rect('a', 0)])
  await click(app, 50, 30)
  await props(app).getByRole('button', { name: 'Width for each side' }).click()
  for (const side of ['Top', 'Right', 'Left']) await type(app, `${side} stroke width`, '0')
  await type(app, 'Bottom stroke width', '3')
  expect((await by(app)).a).toMatchObject({ strokeWidths: [0, 0, 3, 0], strokeWidth: 3 })
  await props(app).getByRole('button', { name: 'Same width on all sides' }).click()
  expect((await by(app)).a).not.toHaveProperty('strokeWidths')

  await props(app).getByRole('button', { name: 'Add stroke' }).click()
  expect((await by(app)).a.strokes).toEqual([{ color: '#2f5bea', width: 6, dash: 'solid', align: 'outside' }])
  const second = props(app).getByRole('group', { name: 'Stroke 2', exact: true }).first()
  await second.getByLabel('Stroke 2 width').fill('4')
  await second.getByLabel('Stroke 2 width').press('Enter')
  await choose(app, 'Stroke 2 position', 'Center')
  await choose(app, 'Stroke 2 style', 'Dashed')
  expect((await by(app)).a.strokes).toEqual([{ color: '#2f5bea', width: 4, dash: 'dashed' }])
  // What a picture shows has room for them.
  await app.exportAs('png')
  expect(app.converted.at(-1)!.svg).toContain('#2f5bea')
  await second.getByRole('button', { name: 'Remove stroke 2' }).click()
  expect((await by(app)).a).not.toHaveProperty('strokes')
})

test('the outline of a frame can be changed and removed', async ({ app, page }) => {
  await app.openBoard([{ id: 'f', type: 'frame', x: 0, y: 0, w: 200, h: 150, rotation: 0, opacity: 1, fill: '#ffffff' }])
  await click(app, 0, 75)
  await type(app, 'Stroke width', '4')
  await choose(app, 'Stroke position', 'Inside')
  expect((await by(app)).f).toMatchObject({ stroke: '#c9ced8', strokeWidth: 4, strokeAlign: 'inside' })
  await type(app, 'Stroke width', '0')
  await expect(page.locator('[data-element=f] svg [stroke="#c9ced8"]')).toHaveCount(0)
  // New shapes keep the stroke they had.
  expect((await app.call('get_board')).style).toMatchObject({ stroke: '#2f5bea', stroke_width: 2 })
})

test('an app can set strokes per side, several strokes and those of frames', async ({ app }) => {
  await app.newCanvas()
  const { created } = await app.call('create_elements', { elements: [
    { type: 'rectangle', x: 0, y: 0, stroke_widths: [0, 0, 1, 0], strokes: [{ color: '#2f5bea', width: 4, align: 'outside' }] },
    { type: 'frame', x: 300, y: 0, stroke: '#ff0000', stroke_width: 3, stroke_align: 'outside', dash: 'dashed' }, { type: 'star', x: 1200, y: 0 }
  ] })
  const ids: string[] = created.map((e: { id: string }) => e.id), full = async () => (await app.call('read_elements', { ids, detail: 'full' })).elements
  const set = (i: number, f: object) => app.call('update_elements', { updates: [{ ids: [ids[i]], ...f }] })
  const now = await full(), box = now.find((e: { type: string }) => e.type === 'rectangle'), frame = now.find((e: { type: string }) => e.type === 'frame')
  expect(box).toMatchObject({ stroke_width: 1, stroke_widths: [0, 0, 1, 0], strokes: [{ color: '#2f5bea', width: 4, dash: 'solid', align: 'outside' }] })
  expect(frame).toMatchObject({ stroke: '#ff0000', stroke_width: 3, stroke_align: 'outside', dash: 'dashed' })
  expect((await set(0, { stroke_widths: box.stroke_widths, strokes: box.strokes })).count).toBe(0)
  await set(0, { stroke_width: 2, strokes: [] })
  await set(1, { stroke_width: 0 })
  const after = await full()
  expect(after.find((e: { type: string }) => e.type === 'rectangle')).not.toHaveProperty('strokes')
  expect(after.find((e: { type: string }) => e.type === 'rectangle')).not.toHaveProperty('stroke_widths')
  expect(after.find((e: { type: string }) => e.type === 'frame').stroke_width).toBe(0)
  await expect(set(2, { stroke_widths: [1, 1, 1, 1] })).rejects.toThrow('stroke_widths does not apply')
  await expect(set(0, { strokes: [{ color: 'nope', width: 1 }] })).rejects.toThrow('not a color')
})
