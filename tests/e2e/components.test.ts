import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const shape = (id: string, x: number, y: number, more: object = {}) => ({ id, name: id, type: 'shape', shape: 'rect', x, y, w: 120, h: 40, fill: '#dbe7ff', text: '', fontSize: 16, align: 'center', color: '#1f2430', radius: 0, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', rotation: 0, opacity: 1, ...more })
const LAYOUT = { direction: 'horizontal', gap: 10, padding: [10, 10, 10, 10], align: 'center', distribute: 'start', width: 'hug', height: 'hug' }
/** A button with an icon and a label, in a frame that hugs them. */
const BUTTON = [
  { id: 'f', name: 'Button', type: 'frame', x: 0, y: 0, w: 100, h: 47, fill: '#ffffff', rotation: 0, opacity: 1, layout: LAYOUT }, shape('i', 10, 10, { w: 20, h: 20, frameId: 'f' }),
  { id: 't', type: 'text', x: 40, y: 10, w: 32, h: 27, text: 'OK', fontSize: 20, color: '#1f2430', align: 'left', rotation: 0, opacity: 1, frameId: 'f' }
]
const read = () => app.saveAs() as Promise<{ elements: Any[]; groups: Any[] }>
const parts = async (folder: string) => { const { elements } = await read(); return Object.fromEntries(elements.filter((e) => e.groupId === folder).map((e) => [e.source ?? e.id, e])) }
const props = () => page.getByRole('complementary', { name: 'Properties' })
const row = (id: string) => page.locator(`[data-layer="${id}"]`)
const panel = () => props().getByRole('group', { name: 'Component', exact: true })
const undo = () => page.keyboard.press('ControlOrMeta+z')
const click = async (x: number, y: number, more: object = {}) => { const p = await app.at(x, y); await page.mouse.click(p.x, p.y, more) }
const pick = async (color: string, v: string) => { await props().getByRole('button', { name: new RegExp(`^${color} color:`) }).click(); await page.getByRole('button', { name: `${color} ${v}` }).click(); await page.keyboard.press('Escape') }
/** Makes a component from everything on the board, and an instance of it below. */
async function component() {
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ControlOrMeta+Alt+k')
  await page.keyboard.press('ControlOrMeta+d')
  await page.keyboard.press('Shift+ArrowDown')
  for (let i = 0; i < 9; i++) await page.keyboard.press('Shift+ArrowDown')
  const { groups } = await read()
  return { main: groups.find((g) => g.component)!.id as string, one: groups.find((g) => g.instance)!.id as string }
}

test('a component and its instance show as such, and the instance follows every change', async () => {
  await app.openBoard(BUTTON)
  const { main, one } = await component()
  await expect(row(main).getByRole('img', { name: 'Main component' })).toBeVisible()
  await expect(row(one).getByRole('img', { name: 'Instance' })).toBeVisible()
  await expect(panel().getByRole('img', { name: 'Instance' })).toBeVisible()
  await expect(panel()).toContainText('Button')
  await row(main).click()
  await expect(panel().getByRole('img', { name: 'Main component' })).toBeVisible()
  await expect(panel().getByTitle('Used once')).toHaveText('1')
  // A change of colour, and text that makes the frame wider.
  await row('i').click()
  await pick('Fill', '#ffe58a')
  await page.locator('[data-element=t]').dblclick()
  await page.keyboard.type('A longer label')
  await page.keyboard.press('Escape')
  let now = await parts(one)
  const { elements } = await read(), f = elements.find((e) => e.id === 'f')
  expect(now.i.fill).toBe('#ffe58a')
  expect(now.t.text).toBe('A longer label')
  expect(now.f).toMatchObject({ w: f.w, x: 20, y: 120 })
  expect(f.w).toBeGreaterThan(130)
  await undo()
  now = await parts(one)
  expect(now.t.text).toBe('OK')
  // The label moves to the front, there and in the instance.
  await row('i').click()
  await page.keyboard.press('ArrowRight')
  now = await parts(one)
  expect(now.t.x).toBeLessThan(now.i.x)
})

test('overrides stay, are reset, and detaching ends the link', async () => {
  await app.openBoard(BUTTON)
  const { main, one } = await component(), ids = await parts(one)
  await page.locator(`[data-element="${ids.t.id}"]`).dblclick()
  await page.keyboard.press('Enter')
  await page.keyboard.type('My own text')
  await page.keyboard.press('Escape')
  await pick('Text', '#d93a34')
  await row(ids.i.id).click()
  await pick('Stroke', '#1e9e62')
  await row('i').click()
  await pick('Fill', '#ffe58a')
  await pick('Stroke', '#7c3aed')
  let now = await parts(one)
  expect(now.t).toMatchObject({ text: 'My own text', color: '#d93a34', overrides: ['text', 'color'] })
  expect(now.i).toMatchObject({ fill: '#ffe58a', stroke: '#1e9e62', overrides: ['stroke'] })
  expect(now.f.w).toBeGreaterThan(130)
  await row(one).click()
  await panel().getByRole('button', { name: 'Reset overrides' }).click()
  now = await parts(one)
  expect([now.t.text, now.i.stroke, now.f.w]).toEqual(['OK', '#7c3aed', (await parts(main)).f.w])
  await expect(panel().getByRole('button', { name: 'Reset overrides' })).toBeDisabled()
  // Its place is its own, and as all of it is in one frame with layout, so can its size be. Those of its parts are not.
  await expect(props().getByLabel('Width', { exact: true })).toBeEnabled()
  await expect(props().getByLabel('X', { exact: true })).toBeEnabled()
  await expect(props().getByRole('group', { name: 'Align' })).toHaveCount(0)
  await row(ids.i.id).click()
  await expect(props().getByLabel('X', { exact: true })).toBeDisabled()
  await expect(props().getByLabel('Width', { exact: true })).toBeDisabled()
  await expect(page.locator('[data-handle]')).toHaveCount(0)
  await panel().getByRole('button', { name: 'Go to main component' }).click()
  await expect(row(main)).toHaveAttribute('aria-selected', 'true')
  await row(one).click()
  await page.keyboard.press('ControlOrMeta+Alt+b')
  await expect(panel()).toHaveCount(0)
  await row('i').click()
  await pick('Fill', '#2f5bea')
  const { groups } = await read()
  expect(groups.find((g) => g.id === one).instance).toBeUndefined()
  expect((await read()).elements.find((e) => e.id === ids.i.id)).toMatchObject({ fill: '#ffe58a' })
})

test('the menu creates, resets, detaches and leads to the main component', async () => {
  await app.openBoard([shape('a', 0, 0), shape('b', 300, 0)])
  await click(60, 20, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Create component' }).click()
  await click(60, 20, { button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Create component' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Duplicate' }).click()
  await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('Shift+ArrowDown')
  await pick('Fill', '#ffe58a')
  const menu = async (name: string) => { await click(80, 80, { button: 'right' }); await page.getByRole('menuitem', { name }).click() }
  await menu('Reset overrides')
  let copy = (await read()).elements.find((e) => e.source)
  expect(copy).toMatchObject({ x: 20, y: 50, fill: '#dbe7ff' })
  await menu('Go to main component')
  // The folder of the component, as one thing.
  await expect(page.locator('[role=treeitem][aria-expanded]', { has: page.getByRole('img', { name: 'Main component' }) })).toHaveAttribute('aria-selected', 'true')
  await page.getByLabel('Zoom to fit').click()
  await menu('Detach instance')
  copy = (await read()).elements.find((e) => e.source)
  expect(copy).toBeUndefined()
})

test('copying makes instances here and ordinary elements elsewhere, and losing the main component harms nothing', async () => {
  await app.openBoard(BUTTON)
  const { main, one } = await component()
  await row(main).click()
  const text = (await app.copy())!
  await page.mouse.move(700, 600)
  await app.paste({ text })
  expect((await read()).groups.filter((g) => g.instance === main)).toHaveLength(2)
  await row(one).click()
  const instance = (await app.copy())!
  await row(main).click()
  await page.keyboard.press('Delete')
  const left = await read()
  expect(left.groups.map((g) => [g.component, g.instance])).toEqual([[undefined, undefined], [undefined, undefined]])
  expect(left.elements).toHaveLength(6)
  expect(left.elements.some((e) => e.source)).toBe(false)
  await undo()
  await expect(row(one).getByRole('img', { name: 'Instance' })).toBeVisible()
  await app.openBoard([])
  await app.paste({ text: instance })
  const other = await read()
  expect(other.elements.map((e) => [e.type, e.source])).toEqual([['frame', undefined], ['shape', undefined], ['text', undefined]])
  expect(other.elements[1].frameId).toBe(other.elements[0].id)
})

test('survives closing and opening, and exports instances as they look', async () => {
  await app.openBoard(BUTTON)
  const { one } = await component(), ids = await parts(one)
  await page.locator(`[data-element="${ids.t.id}"]`).dblclick()
  await page.keyboard.press('Enter')
  await page.keyboard.type('Instance text')
  await page.keyboard.press('Escape')
  const file = await read()
  await app.openBoard(file.elements, file.groups)
  expect(await read()).toEqual(file)
  const visible = page.locator('section:not([hidden])')
  await visible.locator('[data-layer=i]').click()
  await pick('Fill', '#ffe58a')
  expect((await parts(one)).i.fill).toBe('#ffe58a')
  await visible.locator(`[data-layer="${one}"]`).click()
  const svg = String(await app.exportAs('svg'))
  expect(svg).toContain('Instance text')
  expect(svg).toContain('#ffe58a')
  expect(svg).not.toContain('>OK<')
  for (const format of ['png', 'pdf', 'html'] as const) expect((await app.exportAs(format)).length).toBeGreaterThan(0)
})

test('dragging an instance moves it, copies it with Alt, and cannot tear it apart', async () => {
  await app.openBoard([shape('a', 0, 0), shape('b', 0, 60)])
  const { main, one } = await component()
  const drag = async (from: [number, number], to: [number, number]) => { const p = await app.at(...from), q = await app.at(...to); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.keyboard.down('ControlOrMeta'); await page.mouse.move(q.x, q.y, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('ControlOrMeta') }
  await drag([80, 140], [380, 160])
  let now = await parts(one)
  expect([now.a.x, now.a.y, now.b.y]).toEqual([320, 140, 200])
  await page.keyboard.down('Alt')
  await drag([380, 160], [580, 160])
  await page.keyboard.up('Alt')
  expect((await read()).groups.filter((g) => g.instance === main)).toHaveLength(2)
  // One part alone stays in its place.
  await page.locator(`[data-layer="${now.b.id}"]`).click()
  await drag([380, 220], [380, 400])
  now = await parts(one)
  expect(now.b.y).toBe(200)
})

/** A row of a list: an icon, a text that fills the rest, and a button at the end. */
const LIST_ROW = [
  { id: 'f', name: 'Row', type: 'frame', x: 0, y: 0, w: 260, h: 47, fill: '#ffffff', rotation: 0, opacity: 1, layout: { ...LAYOUT, width: 'fixed' } }, shape('i', 10, 13, { w: 20, h: 20, frameId: 'f' }),
  { id: 't', type: 'text', x: 40, y: 10, w: 180, h: 27, text: 'Title', fontSize: 20, color: '#1f2430', align: 'left', rotation: 0, opacity: 1, frameId: 'f', fillWidth: true }, shape('z', 230, 13, { w: 20, h: 20, frameId: 'f' })
]
const setSize = async (label: string, v: string) => { const f = props().getByLabel(label, { exact: true }); await f.fill(v); await f.press('Enter') }

test('an instance has its own width, by handle and by typing, and still follows the main component', async () => {
  await app.openBoard(LIST_ROW)
  const { one } = await component()
  let now = await parts(one)
  expect([now.f.x, now.f.w, now.t.w]).toEqual([20, 260, 180])
  await expect(page.locator('[data-handle=rotate]')).toHaveCount(0)
  const drag = async (dx: number) => {
    const e = page.locator('[data-handle=e]').last(), b = (await e.boundingBox())!, { zoom } = await app.at(0, 0), x = b.x + b.width / 2, y = b.y + b.height / 2
    await page.mouse.move(x, y); await page.mouse.down(); await page.keyboard.down('ControlOrMeta')
    await page.mouse.move(x + dx * zoom, y, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('ControlOrMeta')
  }
  await row(one).click()
  await drag(100)
  now = await parts(one)
  expect(now.f.w).toBeCloseTo(360, 0)
  expect(now.f).toMatchObject({ x: 20, overrides: ['w'] })
  expect([now.t.w, now.z.x - now.f.x]).toEqual([expect.closeTo(280, 0), expect.closeTo(330, 0)])
  await undo()
  expect((await parts(one)).f).toMatchObject({ w: 260 })
  await row(one).click()
  await setSize('Width', '400')
  now = await parts(one)
  expect([now.f.w, now.t.w, now.z.x]).toEqual([400, 320, 390])
  await row('i').click()
  await pick('Fill', '#ffe58a')
  await setSize('Width', '40')
  now = await parts(one)
  expect(now.i).toMatchObject({ w: 40, fill: '#ffe58a' })
  expect([now.f.w, now.t.w]).toEqual([400, 300])
  // More words than fit in the width make the instance higher, and only that one.
  await page.locator(`[data-element="${now.t.id}"]`).dblclick()
  await page.keyboard.press('Enter')
  await page.keyboard.type('A title that is a good deal longer than the room there is for it')
  await page.keyboard.press('Escape')
  now = await parts(one)
  expect(now.t).toMatchObject({ w: 300, fillWidth: true })
  expect(now.t.h).toBeGreaterThan(50)
  expect(now.f).toMatchObject({ w: 400, h: now.t.h + 20 })
  expect((await read()).elements.find((e) => e.id === 'f').h).toBe(47)
  const file = await read()
  await app.openBoard(file.elements, file.groups)
  expect(await read()).toEqual(file)
  await page.locator('section:not([hidden])').locator(`[data-layer="${one}"]`).click()
  await panel().getByRole('button', { name: 'Reset overrides' }).click()
  expect((await parts(one)).f).toMatchObject({ w: 260, h: 47 })
})

test('AI apps can give an instance its own size, and let it fill a list', async () => {
  const groups = [{ id: 'm', name: 'Row', component: true }]
  await app.openBoard(LIST_ROW.map((e) => ({ ...e, groupId: 'm' })), groups)
  const one = async (id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
  const [f, , t] = (await app.call('duplicate_elements', { ids: ['m'], dx: 0, dy: 200 })).created.map((e: Any) => e.id)
  const instance = (await app.call('get_board')).folders.find((g: Any) => g.instance_of).id
  await app.call('transform_elements', { ids: [instance], width: 500 })
  expect(await one(f)).toMatchObject({ width: 500, height: 47, x: 0, y: 200, overrides: ['width'], layout: { width: 'fixed', height: 'hug' } })
  expect(await one(t)).toMatchObject({ width: 420, fill_width: true })
  await app.call('update_elements', { updates: [{ ids: [f], width: 300 }, { ids: ['t'], text: 'New' }] })
  expect([(await one(f)).width, (await one(t)).width, (await one(t)).text]).toEqual([300, 220, 'New'])
  const { frame } = await app.call('arrange_elements', { ids: [instance], action: 'auto_layout' })
  await app.call('update_elements', { updates: [{ ids: [frame], width: 632, layout: { padding: 16 } }] })
  await app.call('update_elements', { updates: [{ ids: [f], fill_width: true }] })
  expect(await one(f)).toMatchObject({ width: 600, fill_width: true })
  expect(await one(f)).not.toHaveProperty('overrides')
  await app.call('update_elements', { updates: [{ ids: [f], fill_width: false }] })
  expect(await one(f)).toMatchObject({ width: 600, overrides: ['width'] })
  await app.call('arrange_elements', { ids: [instance], action: 'reset_overrides' })
  expect(await one(f)).toMatchObject({ width: 260 })
  for (const [name, args, message] of [
    ['update_elements', { updates: [{ ids: [t], width: 5 }] }, 'Only an instance of a component that is one frame with layout'], ['update_elements', { updates: [{ ids: [f], x: 5 }] }, 'updates[0].x'],
    ['transform_elements', { ids: [instance], rotate_by: 5 }, 'has the size and angle of its main component'], ['update_elements', { updates: [{ ids: ['f'], fill_width: true }] }, 'is not in a frame with layout'],
    ['create_elements', { elements: [{ type: 'text', text: 'x', fill_height: true }] }, 'fill_height does not apply to type text']
  ] as const) await expect(app.call(name, args), name).rejects.toThrow(message)
})

test('AI apps can do all of it and read it back', async () => {
  await app.call('create_document', { kind: 'board' })
  const { created } = await app.call('create_elements', { elements: [{ type: 'rectangle', ref: 'box', x: 0, y: 0, width: 200, height: 80, fill: '#ffffff' }, { type: 'text', ref: 'label', x: 20, y: 20, text: 'Title' }] })
  const [box, label] = created.map((e: Any) => e.id)
  const act = (action: string, ids: string[]) => app.call('arrange_elements', { ids, action }), folders = async () => (await app.call('get_board')).folders
  const one = async (id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
  const { component: main } = await act('create_component', [box, label])
  await app.call('edit_layers', { action: 'rename', ids: [main], name: 'Card' })
  const copy = await app.call('duplicate_elements', { ids: [main], dx: 300, dy: 0 }), [b2, l2] = copy.created.map((e: Any) => e.id)
  const list = await folders(), instance = list.find((f: Any) => f.instance_of)
  expect(list).toEqual([{ id: main, name: 'Card', component: true, elements: 2 }, { id: instance.id, name: 'Card', instance_of: main, elements: 2 }])
  await app.call('update_elements', { updates: [{ ids: [l2], text: 'Mine', text_color: '#ff0000' }, { ids: [box], fill: '#eeeeee', width: 260 }] })
  expect(await one(l2)).toMatchObject({ text: 'Mine', copy_of: label, overrides: ['text', 'text_color'], x: 320 })
  expect(await one(b2)).toMatchObject({ fill: '#eeeeee', width: 260, x: 300 })
  await app.call('transform_elements', { ids: [instance.id], dy: 500 })
  expect(await one(b2)).toMatchObject({ y: 500 })
  expect((await act('reset_overrides', [l2])).changed.ids).toEqual([l2])
  expect(await one(l2)).toMatchObject({ text: 'Title' })
  for (const [name, args, message] of [
    ['update_elements', { updates: [{ ids: [b2], width: 5 }] }, 'updates[0].width: "' + b2 + '" is part of an instance'], ['transform_elements', { ids: [instance.id], rotate_by: 5 }, 'has the size and angle of its main component'],
    ['transform_elements', { ids: [b2], dx: 5 }, 'only a part of an instance'], ['edit_layers', { action: 'group', ids: [b2] }, 'keep the folders of the main component'],
    ['edit_layers', { action: 'move', ids: [instance.id], folder: main }, 'cannot contain itself'], ['edit_layers', { action: 'move', ids: [box], folder: instance.id }, 'is or is in an instance'],
    ['arrange_elements', { action: 'create_component', ids: [main] }, 'main component already'], ['arrange_elements', { action: 'detach_instance', ids: [box] }, 'needs an instance']
  ] as const) await expect(app.call(name, args), name).rejects.toThrow(message)
  // A deleted part is hidden, and comes back.
  await app.call('delete_elements', { ids: [l2] })
  expect(await one(l2)).toMatchObject({ hidden: true, overrides: ['hidden'] })
  await act('reset_overrides', [instance.id])
  const board = (await app.call('get_status')).documents[0].id, other = (await app.call('create_document', { kind: 'board' })).id
  await app.call('duplicate_elements', { document: board, ids: [instance.id], to_document: other })
  expect((await app.call('get_board', { document: other })).folders).toEqual([expect.not.objectContaining({ instance_of: main })])
  expect((await app.call('arrange_elements', { document: board, ids: [instance.id], action: 'detach_instance' })).detached).toEqual([instance.id])
  await app.call('update_elements', { document: board, updates: [{ ids: [box], fill: '#123456' }] })
  expect((await app.call('read_elements', { document: board, ids: [b2], detail: 'full' })).elements[0]).toMatchObject({ fill: '#eeeeee', y: 500 })
  await app.call('undo_redo', { document: board, action: 'undo', steps: 2 })
  expect((await app.call('get_board', { document: board })).folders[1]).toMatchObject({ instance_of: main })
})
