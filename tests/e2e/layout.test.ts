import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const rect = (id: string, x: number, y: number, more: object = {}) => ({ id, name: id, type: 'shape', shape: 'rect', x, y, w: 100, h: 40, fill: '#dbe7ff', text: '', fontSize: 16, align: 'center', color: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', rotation: 0, opacity: 1, ...more })
const LAYOUT = { direction: 'vertical', gap: 10, padding: [20, 20, 20, 20], align: 'start', distribute: 'start', width: 'hug', height: 'hug' }
const frame = (id: string, more: object = {}) => ({ id, name: id, type: 'frame', x: 0, y: 0, w: 140, h: 180, fill: '#ffffff', rotation: 0, opacity: 1, layout: LAYOUT, ...more })
const LIST = [frame('f'), rect('a', 20, 20, { frameId: 'f' }), rect('b', 20, 70, { frameId: 'f' }), rect('c', 20, 120, { frameId: 'f' }), rect('z', 400, 20)]

const saved = async () => (await app.saveAs()).elements as Any[]
const byId = async () => Object.fromEntries((await saved()).map((e) => [e.id, e]))
const at = async (id: string) => { const e = (await byId())[id]; return [e.x, e.y, e.w, e.h] }
/** Where an element is on screen right now, in board units. */
const shown = (id: string) => page.locator(`[data-element="${id}"]`).evaluate((e) => { const m = new DOMMatrix(getComputedStyle(e).transform); return [m.e, m.f] })
const props = () => page.getByRole('complementary', { name: 'Properties' })
const layout = () => props().getByRole('group', { name: 'Auto layout' })
const radio = (label: string, name: string) => props().getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name })
const undo = () => page.keyboard.press('ControlOrMeta+z')
const click = async (x: number, y: number, more: object = {}) => { const p = await app.at(x, y); await page.mouse.click(p.x, p.y, more) }
/** Presses at one point of the board and moves to others, with snapping off. */
async function drag(from: [number, number], ...to: [number, number][]) {
  const p = await app.at(...from)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.keyboard.down('ControlOrMeta')
  for (const t of to) { const q = await app.at(...t); await page.mouse.move(q.x, q.y, { steps: 5 }) }
}
const drop = async () => { await page.mouse.up(); await page.keyboard.up('ControlOrMeta') }
const type = async (label: string, v: string) => { const f = props().getByLabel(label, { exact: true }); await f.fill(v); await f.press('Enter') }

test('turns auto layout on for a frame, changes every setting and turns it off', async () => {
  await app.openBoard([frame('f', { w: 400, h: 200, layout: undefined }), rect('a', 30, 30), rect('b', 150, 30)])
  await click(200, 1)
  await props().getByRole('button', { name: 'Auto layout', exact: true }).click()
  await expect(radio('Direction', 'Horizontal')).toBeChecked()
  await expect(layout().getByLabel('Gap', { exact: true })).toHaveValue('20')
  await layout().getByLabel('Frame width').selectOption('hug')
  await layout().getByLabel('Frame height').selectOption('hug')
  expect(await at('f')).toEqual([0, 0, 280, 100])
  await radio('Direction', 'Vertical').click()
  await type('Gap', '5')
  await type('Padding', '8')
  expect([await at('f'), await at('b')]).toEqual([[0, 0, 116, 101], [8, 53, 100, 40]])
  await layout().getByRole('button', { name: 'Padding for each side' }).click()
  await type('Left padding', '50')
  expect(await at('a')).toEqual([50, 8, 100, 40])
  await layout().getByRole('button', { name: 'Same padding on all sides' }).click()
  // A size of its own takes the place of hugging.
  await type('Width', '300')
  await expect(layout().getByLabel('Frame width')).toHaveValue('fixed')
  await radio('Align children', 'Align children right').click()
  expect((await at('a'))[0]).toBe(192)
  await type('Height', '301')
  await radio('Distribute children', 'Space between').click()
  await expect(layout().getByLabel('Gap', { exact: true })).toBeDisabled()
  expect((await at('b'))[1]).toBe(253)
  await layout().getByRole('button', { name: 'Remove auto layout' }).click()
  const e = await byId()
  expect([e.f.layout, e.a.frameId, e.b.y]).toEqual([undefined, undefined, 253])
  await undo()
  expect((await byId()).a.frameId).toBe('f')
})

test('the shortcuts and the menu put a selection into a frame and take the layout off again', async () => {
  await app.openBoard([rect('a', 0, 0), rect('b', 0, 60)])
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Shift+A')
  const [f, a] = await saved()
  expect(f).toMatchObject({ type: 'frame', x: -16, y: -16, w: 132, h: 132, layout: { direction: 'vertical', gap: 20, width: 'hug' } })
  expect(a.frameId).toBe(f.id)
  await page.keyboard.press('Alt+Shift+A')
  expect((await saved())[0].layout).toBeUndefined()
  await undo()
  await click(50, 20, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Auto layout' }).click()
  expect((await saved()).map((e) => e.type)).toEqual(['frame', 'frame', 'shape', 'shape'])
  await click(-10, -10)
  await undo(); await undo()
  expect((await saved()).map((e) => e.id)).toEqual(['a', 'b'])
})

test('dragging a child reorders it, with its place kept free, as one step', async () => {
  await app.openBoard(LIST)
  const before = await byId()
  await drag([70, 40], [70, 100])
  // It is under the pointer, and the others have made room.
  expect([await shown('a'), await shown('b'), await shown('c')]).toEqual([[20, 80], [20, 20], [20, 120]])
  const q = await app.at(70, 170)
  await page.mouse.move(q.x, q.y, { steps: 5 })
  expect(await shown('c')).toEqual([20, 70])
  await drop()
  expect((await saved()).map((e) => [e.id, e.y])).toEqual([['f', 0], ['b', 20], ['c', 70], ['a', 120], ['z', 20]])
  await undo()
  expect(await byId()).toEqual(before)
  await expect(page.getByLabel('Undo')).toBeDisabled()
  // Escape puts everything back.
  await drag([70, 40], [70, 170])
  await page.keyboard.press('Escape')
  await drop()
  expect(await byId()).toEqual(before)
  await page.keyboard.press('ArrowDown')
  expect((await saved()).map((e) => e.id)).toEqual(['f', 'b', 'a', 'c', 'z'])
})

test('dragging in and out adds and removes children, and the frame follows', async () => {
  await app.openBoard(LIST)
  await drag([450, 40], [75, 65])
  expect((await shown('b'))[1]).toBe(120)
  await drop()
  expect((await saved()).map((e) => e.id)).toEqual(['f', 'a', 'z', 'b', 'c'])
  expect(await at('f')).toEqual([0, 0, 140, 230])
  await drag([70, 40], [500, 300])
  await drop()
  const e = await byId()
  expect([e.a.frameId, e.a.x, e.a.y, e.z.y, e.f.h]).toEqual([undefined, 450, 280, 20, 180])
  // A copy dragged from a child becomes a child as well.
  await page.keyboard.down('Alt')
  await drag([70, 40], [70, 150])
  await drop()
  await page.keyboard.up('Alt')
  expect((await saved()).filter((x) => x.frameId === 'f')).toHaveLength(4)
})

test('text that grows, new elements, hiding and deleting arrange the frame again, also after opening the file again', async () => {
  await app.openBoard([frame('f', { h: 130, layout: { ...LAYOUT, align: 'center' } }), { id: 't', type: 'text', x: 20, y: 20, w: 22, h: 27, text: 'Hi', fontSize: 20, color: '#1f2430', align: 'left', rotation: 0, opacity: 1, frameId: 'f' }, rect('b', 20, 60, { frameId: 'f' })])
  await page.locator('[data-element=t]').dblclick()
  await page.keyboard.type('A label\nwith a second line')
  await page.keyboard.press('Escape')
  let e = await byId()
  expect(e.t.h).toBe(54)
  expect(e.t.w).toBeGreaterThan(150)
  expect(e.f).toMatchObject({ w: e.t.w + 40, h: 144 })
  expect(e.b).toMatchObject({ x: 20 + (e.t.w - 100) / 2, y: 84 })
  await undo()
  expect((await byId()).f.h).toBe(117)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  // Drawn on the frame, a rectangle joins at the place where it was drawn.
  await app.tool('Rectangle')
  await drag([30, 78], [60, 118]); await drop()
  const made = await saved()
  expect(made.map((x) => x.frameId)).toEqual([undefined, 'f', 'f', 'f'])
  expect(made.at(-1)).toMatchObject({ id: 'b', y: 84 + made[2].h + 10 })
  await page.locator('[data-layer=t]').getByRole('button', { name: 'Hide' }).click()
  expect((await byId()).b.y).toBe(20 + made[2].h + 10)
  await page.locator(`[data-layer="${made[2].id}"]`).click()
  await page.keyboard.press('Delete')
  e = await byId()
  expect(e.b.y).toBe(20)
  const file = await app.saveAs()
  await app.openBoard(file.elements)
  expect((await app.saveAs()).elements).toEqual(file.elements)
})

test('an empty text put on the frame leaves no trace', async () => {
  await app.openBoard(LIST)
  await app.tool('Text')
  await click(70, 65)
  await page.keyboard.press('Escape')
  expect(await saved()).toEqual(LIST)
  await expect(page.getByLabel('Undo')).toBeDisabled()
})

test('fields that the layout decides cannot be typed in', async () => {
  await app.openBoard(LIST)
  await click(70, 40)
  for (const [name, off] of [['X', true], ['Y', true], ['Width', false], ['Height', false]] as const) await expect(props().getByLabel(name, { exact: true }))[off ? 'toBeDisabled' : 'toBeEnabled']()
  await type('Height', '90')
  expect([await at('b'), await at('f')]).toEqual([[20, 120, 100, 40], [0, 0, 140, 230]])
})

test('a child fills its frame when told to, until it is given a size', async () => {
  await app.openBoard([frame('f', { w: 400, h: 300, layout: { ...LAYOUT, width: 'fixed', height: 'fixed' } }), ...LIST.slice(1)])
  await click(70, 40)
  const width = props().getByLabel('Element width'), height = props().getByLabel('Element height')
  await width.selectOption('fill')
  await height.selectOption('fill')
  expect([await at('a'), await at('b'), await at('c')]).toEqual([[20, 20, 360, 160], [20, 190, 100, 40], [20, 240, 100, 40]])
  expect(await shown('b')).toEqual([20, 190])
  await undo()
  await expect(height).toHaveValue('fixed')
  await type('Width', '200')
  await expect(width).toHaveValue('fixed')
  expect((await byId()).a).not.toHaveProperty('fillWidth')
  // In a frame that hugs its children there is no height left, but there is a widest child.
  await click(390, 1)
  await layout().getByLabel('Frame height').selectOption('hug')
  await layout().getByLabel('Frame width').selectOption('hug')
  await click(70, 90)
  await expect(height.locator('option[value=fill]')).toBeDisabled()
  await width.selectOption('fill')
  expect([await at('f'), await at('b')]).toEqual([[0, 0, 240, 180], [20, 70, 200, 40]])
  // Outside of a frame there is nothing to choose.
  await click(450, 40)
  await expect(props().getByLabel('Width', { exact: true })).toBeVisible()
  await expect(width).toHaveCount(0)
})

test('the title of a frame can be hidden, on the board and in files', async () => {
  await app.openBoard([frame('f', { name: 'Home screen' })])
  await click(70, 1)
  const title = page.locator('[data-element=f] text'), box = props().getByRole('button', { name: 'Show title' })
  await expect(title).toHaveText('Home screen')
  expect(String(await app.exportAs('svg'))).toContain('Home screen</text>')
  await expect(box).toHaveAttribute('aria-pressed', 'true')
  await box.click()
  await expect(title).toHaveCount(0)
  expect((await byId()).f).toMatchObject({ name: 'Home screen', hideTitle: true })
  expect(String(await app.exportAs('svg'))).not.toContain('Home screen</text>')
  for (const format of ['png', 'pdf'] as const) { await app.exportAs(format); expect(app.converted.at(-1)!.svg).not.toContain('Home screen</text>') }
  await undo()
  await expect(title).toHaveText('Home screen')
  const get = async () => (await app.call('read_elements', { ids: ['f'], detail: 'full' })).elements[0]
  expect(await get()).not.toHaveProperty('hide_title')
  await app.call('update_elements', { updates: [{ ids: ['f'], hide_title: true }] })
  expect(await get()).toMatchObject({ name: 'Home screen', hide_title: true })
  await expect(title).toHaveCount(0)
  await app.call('update_elements', { updates: [{ ids: ['f'], hide_title: false }] })
  expect((await byId()).f).not.toHaveProperty('hideTitle')
})

test('AI apps can make, read, fill and rearrange a frame with layout', async () => {
  await app.call('create_document', { kind: 'board' })
  const { created } = await app.call('create_elements', { elements: [
    { type: 'rectangle', ref: 'one', in_frame: 'row', width: 50, height: 50 }, { type: 'frame', ref: 'row', x: 100, y: 100, layout: { direction: 'horizontal', gap: 4, padding: [1, 2, 3, 4], align: 'center' } },
    { type: 'text', ref: 'two', in_frame: 'row', text: 'Label' }, { type: 'ellipse', ref: 'far', x: 900, y: 0, width: 20, height: 20 }
  ] })
  const id = Object.fromEntries(created.map((e: Any) => [e.ref, e.id]))
  const read = async (ref: string) => (await app.call('read_elements', { ids: [id[ref]], detail: 'full' })).elements[0]
  const kids = async () => (await app.call('read_elements')).elements.filter((e: Any) => e.in_frame === id.row).map((e: Any) => Object.keys(id).find((k) => id[k] === e.id))
  const row = await read('row')
  expect(row).toMatchObject({ x: 100, y: 100, height: 54, layout: { direction: 'horizontal', gap: 4, padding: [1, 2, 3, 4], align: 'center', distribute: 'start', width: 'hug', height: 'hug' } })
  expect(created[0]).toMatchObject({ x: 104, y: 101 })
  expect(await kids()).toEqual(['one', 'two'])
  // Moved onto it, and put into it by id.
  await app.call('transform_elements', { ids: [id.far], x: 100, y: 110 })
  expect(await kids()).toEqual(['far', 'one', 'two'])
  await app.call('edit_layers', { action: 'move', ids: [id.one], below: id.far })
  expect(await kids()).toEqual(['one', 'far', 'two'])
  await app.call('transform_elements', { ids: [id.far], dx: 0, dy: 500 })
  expect(await kids()).toEqual(['one', 'two'])
  await app.call('update_elements', { updates: [{ ids: [id.far], in_frame: id.row }, { ids: [id.row], layout: { gap: 10, padding: 0 } }] })
  expect(await kids()).toEqual(['one', 'two', 'far'])
  await app.call('update_elements', { updates: [{ ids: [id.row], width: 500, layout: { distribute: 'end' } }] })
  expect(await read('far')).toMatchObject({ x: 580 })
  expect((await read('row')).layout).toMatchObject({ width: 'fixed', height: 'hug' })
  await app.call('undo_redo', { action: 'undo' })
  expect((await read('row')).layout).toMatchObject({ width: 'hug' })
  await app.call('arrange_elements', { ids: [id.row], action: 'remove_auto_layout' })
  expect(await read('row')).not.toHaveProperty('layout')
  // Turned on again, what is on the frame becomes its children.
  await app.call('update_elements', { updates: [{ ids: [id.row], layout: { direction: 'horizontal' } }] })
  expect(await kids()).toEqual(['one', 'two', 'far'])
  const { frame: outer } = await app.call('arrange_elements', { ids: [id.row], action: 'auto_layout' })
  expect(await read('row')).toMatchObject({ in_frame: outer })
  for (const [args, message] of [
    [{ elements: [{ type: 'text', text: 'x', in_frame: id.one }] }, 'is not a frame with layout'], [{ elements: [{ type: 'text', text: 'x', in_frame: 'nope' }] }, 'no element with the id or ref "nope"'],
    [{ elements: [{ type: 'rectangle', layout: {} }] }, 'layout does not apply to type rectangle'], [{ elements: [{ type: 'frame', layout: { padding: [1, 2] } }] }, 'must have 4 to 4 items'], [{ elements: [{ type: 'frame', layout: { gap: -1 } }] }, 'must be from 0']
  ] as const) await expect(app.call('create_elements', args)).rejects.toThrow(message)
})

test('exports what the frame shows, with children that stick out', async () => {
  await app.openBoard([frame('f', { h: 60, layout: { ...LAYOUT, height: 'fixed' } }), rect('a', 20, 20, { frameId: 'f' }), rect('b', 20, 70, { frameId: 'f', text: 'Sticks out' }), rect('z', 600, 0, { text: 'Elsewhere' })])
  await click(70, 1)
  const svg = String(await app.exportAs('svg'))
  expect(svg).toContain('Sticks out')
  expect(svg).not.toContain('Elsewhere')
  for (const format of ['png', 'pdf', 'html'] as const) expect((await app.exportAs(format)).length).toBeGreaterThan(0)
})
