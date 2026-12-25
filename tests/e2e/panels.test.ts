import type { Locator, Page } from '@playwright/test'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page
const out = join(__dirname, '../../test-results/panels')
test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const base = { rotation: 0, opacity: 1 }
const paint = { fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid' }
const words = { text: '', fontSize: 16, color: '#1f2430', align: 'left' }
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const rect = (id: string, x = 0, y = 0, more: object = {}) => ({ id, name: id, type: 'shape', shape: 'rect', radius: 6, x, y, w: 100, h: 80, ...base, ...paint, ...words, align: 'center', ...more })
const EVERY = [
  { id: 'frame', type: 'frame', x: 0, y: 0, w: 300, h: 200, fill: '#ffffff', ...base },
  rect('rect', 40, 40),
  { id: 'sticky', type: 'sticky', x: 340, y: 0, w: 140, h: 140, fill: '#ffe58a', ...base, ...words, text: 'Remember' },
  { id: 'text', type: 'text', x: 340, y: 180, w: 110, h: 27, ...base, ...words, text: 'Hello there', fontSize: 20 },
  { id: 'line', type: 'line', x: 0, y: 260, w: 200, h: 40, a: { x: 0, y: 260 }, b: { x: 200, y: 300 }, stroke: '#1f2430', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...base },
  { id: 'draw', type: 'draw', x: 240, y: 260, w: 100, h: 40, points: [[0, 0, 0.5], [0.5, 1, 0.5], [1, 0, 0.5]], stroke: '#d93a34', strokeWidth: 3, ...base },
  { id: 'image', type: 'image', x: 380, y: 260, w: 80, h: 60, src: PIXEL, ...base },
  { id: 'doc', type: 'doc', kind: 'markdown', title: 'Plan', content: '# Plan', x: 0, y: 340, w: 260, h: 160, ...base }
]

async function open(elements: object[], groups: object[] = []) {
  await app.openBoard(elements, groups)
  await expect(rows().first()).toBeVisible({ timeout: 30_000 })
}
/** What the board would save right now. */
const read = (): Promise<{ background: string; elements: Any[]; groups: Any[] }> => app.saveAs()
const el = async (id: string) => (await read()).elements.find((e) => e.id === id)
const order = async () => (await read()).elements.map((e) => e.id)

const layers = () => page.getByRole('complementary', { name: 'Layers' })
const rows = () => layers().getByRole('treeitem')
const row = (id: string) => page.locator(`[data-layer="${id}"]`)
const props = () => page.getByRole('complementary', { name: 'Properties' })
const field = (name: string) => props().getByLabel(name, { exact: true })
/** The row of a colour, and the popover it opens. */
const color = (name: string) => props().getByRole('button', { name: new RegExp(`^${name} color:`) })
const palette = (name: string) => props().getByRole('dialog', { name: `${name} color` })
const openColor = async (name: string) => { await color(name).click(); await expect(palette(name)).toBeVisible() }
const groupButton = () => props().getByRole('button', { name: 'Group', exact: true })
const ungroupButton = () => props().getByRole('button', { name: 'Ungroup', exact: true })
const on = () => page.locator('[data-layer][aria-selected=true]').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.layer))
const undo = () => page.keyboard.press('ControlOrMeta+z')
const canUndo = () => page.getByLabel('Undo').isEnabled()
const radio = (label: string, name: string) => props().getByRole('radiogroup', { name: label, exact: true }).getByRole('radio', { name })
const type = async (f: Locator, v: string, key = 'Enter') => { await f.click(); await f.fill(v); await page.keyboard.press(key) }

test('numeric fields commit, cancel, step and refuse bad input', async () => {
  await open([rect('a', 10, 20)])
  await row('a').click()
  const x = field('X'), w = field('Width')
  await type(x, '33.5')
  await expect(x).toHaveValue('33.5')
  await expect(x).not.toBeFocused()
  await x.fill('-40')
  await field('Y').click()
  expect(await el('a')).toMatchObject({ x: -40, y: 20 })

  await type(x, '999', 'Escape')
  await expect(x).toHaveValue('-40')
  for (const bad of ['', '   ', 'abc', '1e999', '1e308', '-', '5px']) {
    await type(x, bad)
    await expect(x).toHaveValue('-40')
  }
  // A value below the minimum snaps to it, even when that changes nothing.
  await type(w, '-5')
  await expect(w).toHaveValue('1')
  await type(w, '0')
  await expect(w).toHaveValue('1')
  await type(field('Rotation'), '-90')
  await expect(field('Rotation')).toHaveValue('270')

  await undo(); await undo(); await undo(); await undo()
  await expect(x).toHaveValue('10')
  await expect(w).toHaveValue('100')
  expect(await canUndo()).toBe(false)

  await x.click()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(x).toHaveValue('2')
  await page.keyboard.press('Enter')
  await undo()
  await expect(x).toHaveValue('10')
  // Retyping the same value is not a change.
  await type(x, '10.0')
  expect(await canUndo()).toBe(false)
})

test('every element type offers the controls that work on it', async () => {
  await open(EVERY)
  const groups = () => props().locator('[role=group], [role=radiogroup]').evaluateAll((g) => g.map((e) => e.getAttribute('aria-label')))
  const fields = () => props().locator('input[inputmode=decimal]').evaluateAll((g) => g.map((e) => e.getAttribute('aria-label')).filter((n) => n !== 'Opacity'))
  const letters = ['Text size', 'Text weight', 'Line height', 'Letter spacing', 'Maximum lines'], step: Record<string, number> = { 'Text weight': 100, 'Line height': 0.05, 'Letter spacing': 0.5 }
  const at = ['X', 'Y', 'Width', 'Height', 'Rotation'], arrange = 'Flip, rotate and match size'
  const expected: Record<string, [string[], string[]]> = {
    frame: [[arrange, 'Fill', 'Fill type', 'Theme', 'Stroke', 'Stroke position', 'Stroke style'], [...at, 'Radius', 'Stroke width']],
    rect: [[arrange, 'Fill', 'Fill type', 'Stroke', 'Stroke position', 'Stroke style', 'Text'], [...at, 'Radius', 'Stroke width', ...letters]],
    sticky: [[arrange, 'Fill', 'Text'], [...at, ...letters]],
    text: [[arrange, 'Text'], ['X', 'Y', 'Width', 'Rotation', ...letters]],
    line: [[arrange, 'Stroke', 'Stroke style', 'Line ends', 'Line corners', 'Line route'], ['Stroke width']],
    draw: [[arrange, 'Stroke'], [...at, 'Stroke width']],
    image: [[arrange, 'Image'], [...at, 'Radius']],
    doc: [[arrange], at]
  }
  for (const [id, [g, f]] of Object.entries(expected)) {
    await row(id).click()
    expect([id, await groups(), await fields()]).toEqual([id, g, f])
    for (const name of f) {
      const input = field(name), before = Number(await input.inputValue())
      await input.click()
      await page.keyboard.press('ArrowUp')
      await expect(input).toHaveValue(String(Math.round((before + (step[name] ?? 1)) * 100) / 100))
      await page.keyboard.press('Enter')
    }
    await field('Opacity').focus()
    await page.keyboard.press('ArrowDown')
    await expect(field('Opacity')).toHaveValue('99')
    await page.screenshot({ path: join(out, `type-${id}.png`) })
  }

  const { elements } = await read()
  const by = Object.fromEntries(elements.map((e) => [e.id, e]))
  // The rectangle sits on the frame, so it moved with it and then once more by itself.
  expect(by.rect).toMatchObject({ x: 42, y: 42, w: 101, h: 81, rotation: 1, radius: 7, strokeWidth: 3, fontSize: 17, opacity: 0.99 })
  expect(by.text.fontSize).toBe(21)

  await row('doc').click()
  await type(field('Width'), '3')
  await expect(field('Width')).toHaveValue('120')
  await row('line').click()
  await type(field('Stroke width'), '0')
  await expect(field('Stroke width')).toHaveValue('0.5')
  await page.getByLabel('Start arrow').click()
  await page.getByLabel('End arrow').click()
  await radio('Stroke style', 'Dotted').click()
  expect(await el('line')).toMatchObject({ startArrow: true, endArrow: false, dash: 'dotted' })
})

test('a rotated element keeps its corner in place when its size is typed', async () => {
  await open([rect('a', 0, 0, { rotation: 90 })])
  await row('a').click()
  // The nw handle marks the element's own top left corner, wherever the rotation puts it.
  const corner = async () => { const b = (await page.locator('[data-handle=nw]').boundingBox())!; return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)] }
  const before = await corner()
  await type(field('Width'), '300')
  await expect(field('Width')).toHaveValue('300')
  expect(await corner()).toEqual(before)
})

test('text boxes keep their lines when the size or weight changes', async () => {
  await open(EVERY)
  await row('text').click()
  const lines = page.locator('[data-element=text] tspan')
  await expect(lines).toHaveCount(1)
  await type(field('Text size'), '48')
  await expect(lines).toHaveCount(1)
  await props().getByLabel('Bold').click()
  await expect(lines).toHaveCount(1)
  await type(field('Width'), '60')
  expect(await lines.count()).toBeGreaterThan(1)
  const text = await el('text')
  expect(text.h).toBeGreaterThan(48 * 2)
})

test('mixed selections show what differs and change only what fits', async () => {
  await open(EVERY)
  await page.getByTestId('canvas').click({ position: { x: 20, y: 300 } })
  await page.keyboard.press('ControlOrMeta+a')
  await expect(props().getByRole('heading', { name: '8 selected' })).toBeVisible()
  await expect(field('Stroke width')).toHaveAttribute('placeholder', 'Mixed')
  await expect(field('Stroke width')).toHaveValue('')
  await expect(color('Stroke')).toHaveText('Mixed')
  await openColor('Stroke')
  await expect(palette('Stroke').getByRole('button')).toHaveCount(12)
  await expect(palette('Stroke').locator('[aria-pressed=true]')).toHaveCount(0)
  await expect(field('Stroke hex')).toHaveAttribute('placeholder', 'Mixed')
  await expect(field('Stroke hex')).toHaveValue('')
  await page.screenshot({ path: join(out, 'mixed.png') })
  // Leaving a mixed field alone changes nothing.
  await field('Stroke hex').click()
  await page.keyboard.press('Enter')
  await field('Stroke width').click()
  await page.keyboard.press('Enter')
  expect(await canUndo()).toBe(false)

  await openColor('Fill')
  await props().getByLabel('Fill none').click()
  await type(field('Stroke width'), '0')
  await field('X').fill('100')
  await page.keyboard.press('Enter')
  const by = Object.fromEntries((await read()).elements.map((e) => [e.id, e]))
  expect(by.rect).toMatchObject({ fill: 'none', strokeWidth: 0, x: 140 })
  expect(by.sticky.fill).toBe('#ffe58a')
  expect(by.frame).toMatchObject({ fill: '#ffffff', x: 100 })
  expect(by.line.strokeWidth).toBe(0.5)
  expect(by.line.a.x).toBe(100)
  expect(by.image).not.toHaveProperty('strokeWidth')
})

test('locked elements cannot be changed, and the rest of a selection can', async () => {
  await open([rect('a', 0, 0, { locked: true }), rect('b', 200)])
  await row('a').click()
  await expect(field('X')).toBeDisabled()
  await expect(color('Fill')).toBeDisabled()
  await color('Fill').click({ force: true })
  await expect(palette('Fill')).toHaveCount(0)
  await expect(props().getByLabel('Opacity')).toBeDisabled()
  await expect(props().getByLabel('Delete')).toBeDisabled()
  await page.screenshot({ path: join(out, 'locked.png') })
  await row('b').click({ modifiers: ['Shift'] })
  await expect(props().getByText('1 locked and won’t change.')).toBeVisible()
  await expect(groupButton()).toHaveCount(0)
  await openColor('Fill')
  await props().getByLabel('Fill #d93a34').click()
  const [a, b] = (await read()).elements
  expect([a.fill, b.fill]).toEqual(['#dbe7ff', '#d93a34'])
  await undo()
  expect(await canUndo()).toBe(false)

  await row('a').click()
  await props().getByLabel('Unlock').click()
  await type(field('X'), '7')
  const free = await el('a')
  expect([free.x, !!free.locked]).toEqual([7, false])
})

test('a colour picker drag is one undo step, and so is each opacity', async () => {
  await open([rect('a')])
  await row('a').click()
  const opacity = field('Opacity')
  await type(opacity, '60')
  // Longer than the window in which the board merges changes by itself.
  await page.waitForTimeout(900)
  await type(opacity, '3')
  await expect(opacity).toHaveValue('5')
  // The field gave the keyboard back, so undo works without clicking the canvas first.
  await undo()
  await expect(opacity).toHaveValue('60')
  await undo()
  await expect(opacity).toHaveValue('100')
  expect(await canUndo()).toBe(false)

  await openColor('Fill')
  const picker = props().getByLabel('Fill custom')
  const pick = (v: string) => picker.evaluate((e: HTMLInputElement, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, v)
    // Some platforms send both events for every colour the pointer passes over.
    e.dispatchEvent(new Event('input', { bubbles: true }))
    e.dispatchEvent(new Event('change', { bubbles: true }))
  }, v)
  await pick('#111111')
  await page.waitForTimeout(900)
  await pick('#222222')
  await expect(picker).toHaveValue('#222222')
  await undo()
  await expect(picker).toHaveValue('#dbe7ff')
  expect(await canUndo()).toBe(false)
  // Undoing while the picker is open must not swallow the next colour's undo step.
  await pick('#333333')
  await undo()
  await pick('#444444')
  await undo()
  await expect(picker).toHaveValue('#dbe7ff')

  await page.getByTestId('canvas').click({ position: { x: 20, y: 300 } })
  await openColor('Background')
  await props().getByLabel('Background #ffffff').click()
  expect((await read()).background).toBe('#ffffff')
  await undo()
  expect((await read()).background).toBe('#f6f7f9')

  // Typing a colour works where the webview has no picker.
  await row('a').click()
  await openColor('Fill')
  const hex = field('Fill hex')
  await type(hex, 'ABC')
  await expect(hex).toHaveValue('aabbcc')
  await type(hex, 'reddish')
  await expect(hex).toHaveValue('aabbcc')
  await type(hex, '#D93A34')
  await expect(props().getByLabel('Fill #d93a34')).toHaveAttribute('aria-pressed', 'true')
})

test('groups from the inspector', async () => {
  await open([rect('a'), rect('b', 200), rect('c', 400)])
  await row('a').click()
  await row('b').click({ modifiers: ['ControlOrMeta'] })
  await expect(ungroupButton()).toHaveCount(0)
  await groupButton().click()
  // Grouping a whole group again would do nothing.
  await expect(groupButton()).toHaveCount(0)
  const [a, b, c] = [await el('a'), await el('b'), await el('c')]
  expect(a.groupId).toBeTruthy()
  expect([b.groupId, c.groupId]).toEqual([a.groupId, undefined])
  await type(field('X'), '50')
  await type(field('Width'), '600')
  const [d, e] = [await el('a'), await el('b')]
  expect([d.x, d.w, e.x, e.w]).toEqual([50, 200, 450, 200])
  await ungroupButton().click()
  expect((await el('a')).groupId).toBeUndefined()
})

test('selects layers with range and toggle clicks and brings the selection into view', async () => {
  await open(Array.from({ length: 200 }, (_, i) => rect(`r${i}`, (i % 20) * 120, Math.floor(i / 20) * 100)))
  await row('r199').click()
  await row('r195').click({ modifiers: ['Shift'] })
  expect(await on()).toEqual(['r199', 'r198', 'r197', 'r196', 'r195'])
  await row('r197').click({ modifiers: ['Shift'] })
  expect(await on()).toEqual(['r199', 'r198', 'r197'])
  await row('r198').click({ modifiers: ['ControlOrMeta'] })
  await row('r193').click({ modifiers: ['ControlOrMeta'] })
  expect(await on()).toEqual(['r199', 'r197', 'r193'])

  // Selecting on the canvas scrolls its layer into view.
  const r0 = (await page.locator('[data-element=r0]').boundingBox())!
  await page.mouse.click(r0.x + r0.width / 2, r0.y + r0.height / 2)
  await expect(row('r0')).toBeInViewport({ ratio: 1 })
  await expect(row('r0')).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: join(out, 'scrolled.png') })
  // Scrolling away stays put until the selection changes.
  await layers().evaluate((p) => { p.scrollTop = 0 })
  await page.keyboard.press('ArrowRight')
  await expect(row('r199')).toBeInViewport()
})

test('reorders layers by dragging', async () => {
  await open(['a', 'b', 'c', 'd', 'e'].map((id, i) => rect(id, i * 120)))
  const grab = async (id: string, to: string, edge: 'above' | 'below', release = true) => {
    const p = (await row(id).boundingBox())!, q = (await row(to).boundingBox())!
    await page.mouse.move(p.x + 30, p.y + 14)
    await page.mouse.down()
    await page.mouse.move(p.x + 30, q.y + (edge === 'above' ? 3 : 25), { steps: 5 })
    if (release) await page.mouse.up()
  }
  await grab('a', 'e', 'above')
  expect(await order()).toEqual(['b', 'c', 'd', 'e', 'a'])
  expect(await on()).toEqual(['a'])
  await row('d').click({ modifiers: ['ControlOrMeta'] })
  await grab('d', 'b', 'below', false)
  await expect(page.getByTestId('layer-drop')).toBeVisible()
  await page.screenshot({ path: join(out, 'dragging.png') })
  await page.mouse.up()
  expect(await order()).toEqual(['d', 'a', 'b', 'c', 'e'])
  await undo()
  expect(await order()).toEqual(['b', 'c', 'd', 'e', 'a'])
  await undo()
  expect(await canUndo()).toBe(false)

  // Escape cancels, and dropping a row where it was is not a change.
  await grab('a', 'e', 'above', false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await grab('c', 'c', 'below')
  expect(await order()).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect(await canUndo()).toBe(false)
})

test('a dragged row lands where it is released, even before the last move is drawn', async () => {
  await open(['a', 'b', 'c', 'd', 'e'].map((id, i) => rect(id, i * 120)))
  const p = (await row('a').boundingBox())!, q = (await row('e').boundingBox())!
  await page.mouse.move(p.x + 30, p.y + 14)
  await page.mouse.down()
  await page.mouse.move(p.x + 30, p.y - 30, { steps: 4 })
  await expect(page.getByTestId('layer-drop')).toBeVisible()
  // Both events in one task, as when the pointer is quick or the app is busy.
  await row('a').evaluate((li, at) => {
    for (const type of ['pointermove', 'pointerup']) li.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1, clientX: at.x, clientY: at.y }))
  }, { x: p.x + 30, y: q.y + 3 })
  await page.mouse.up()
  expect(await order()).toEqual(['b', 'c', 'd', 'e', 'a'])

  // The same when not even the start of the drag was drawn.
  const last = (await row('b').boundingBox())!, top = (await row('a').boundingBox())!
  await page.mouse.move(last.x + 30, last.y + 14)
  await page.mouse.down()
  await row('b').evaluate((li, at) => {
    for (const type of ['pointermove', 'pointerup']) li.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1, clientX: at.x, clientY: at.y }))
  }, { x: top.x + 30, y: top.y + 3 })
  await page.mouse.up()
  expect(await order()).toEqual(['c', 'd', 'e', 'a', 'b'])
})

test('renames, locks and hides layers without taking canvas shortcuts', async () => {
  await open([rect('a'), { ...EVERY[7], id: 'doc' }])
  await row('a').locator('.name').dblclick()
  const name = page.getByLabel('Layer name')
  await name.fill('Box')
  await page.keyboard.press('Escape')
  await expect(row('a')).toHaveText('a')
  await row('a').locator('.name').dblclick()
  await page.keyboard.type('Box')
  await page.keyboard.press('Enter')
  await expect(row('a')).toHaveText('Box')
  await page.keyboard.press('ArrowRight')
  expect(await el('a')).toMatchObject({ name: 'Box', x: 1 })
  // Clearing a name returns to the automatic one; a document keeps its title.
  await row('a').locator('.name').dblclick()
  await name.fill('')
  await page.keyboard.press('Enter')
  await expect(row('a')).toHaveText('Rectangle')
  await row('doc').locator('.name').dblclick()
  await name.fill(' ')
  await row('a').click()
  await expect(row('doc')).toHaveText('Plan')
  expect(await on()).toEqual(['a'])

  // Quick clicks on a button toggle twice and never start renaming.
  await row('a').getByLabel('Lock').dblclick()
  await expect(name).toHaveCount(0)
  expect(!!(await el('a')).locked).toBe(false)
  await row('a').getByLabel('Hide').click()
  await expect(page.locator('[data-element=a]')).toHaveCount(0)
  await row('a').getByLabel('Show').click()
  // Space pans instead of pressing the button again, and Enter edits the element.
  await page.keyboard.press('Space')
  await expect(page.locator('[data-element=a]')).toHaveCount(1)
  await props().getByLabel('Bold').click()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Element text')).toBeFocused()
  await row('doc').click()
  await expect(page.getByLabel('Element text')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(row('doc')).toHaveCount(0)
})

test('works from the keyboard', async () => {
  await open(['a', 'b', 'c', 'd'].map((id, i) => rect(id, i * 120)))
  await row('d').focus()
  await page.keyboard.press('ArrowDown')
  await expect(row('c')).toBeFocused()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  expect(await on()).toEqual(['c', 'b', 'a'])
  expect((await el('a')).x).toBe(0)
  await page.keyboard.press('Home')
  await page.keyboard.press('F2')
  await page.keyboard.type('Top')
  await page.keyboard.press('Enter')
  await expect(row('d')).toHaveText('Top')
  await expect(row('d')).toBeFocused()
  await page.keyboard.press(app.nextControl)
  await expect(row('d').getByLabel('Lock')).toBeFocused()
  await page.keyboard.press('Enter')
  expect((await el('d')).locked).toBe(true)
  await page.keyboard.press('Space')
  expect(!!(await el('d')).locked).toBe(false)
  await expect(page.getByLabel('Element text')).toHaveCount(0)

  // The toolbar is one Tab stop and arrow keys move inside it.
  const tools = page.getByRole('toolbar')
  await tools.getByLabel('Select', { exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(tools.getByLabel('Rectangle')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(tools.getByLabel('Rectangle')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press(app.nextControl)
  await expect(tools.locator(':focus')).toHaveCount(0)
  await tools.getByLabel('Select', { exact: true }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(tools.getByLabel('Add from file')).toBeFocused()

  // Every control has a name.
  const unnamed = await page.locator('aside, [data-ui]').locator('button, input:not([type=file]), select').evaluateAll((l) => l.filter((e) => !e.getAttribute('aria-label') && !e.textContent?.trim() && !e.closest('label')?.textContent).length)
  expect(unnamed).toBe(0)
})

// Panel, top first: top, Outer [ a, Inner [ b, c ], d ], low
const NESTED: [object[], object[]] = [
  [rect('low', 0, 200), rect('d', 480, 0, { groupId: 'outer' }), rect('c', 360, 0, { groupId: 'inner' }), rect('b', 240, 0, { groupId: 'inner' }), rect('a', 120, 0, { groupId: 'outer' }), rect('top')],
  [{ id: 'outer', name: 'Outer' }, { id: 'inner', name: 'Inner', parentId: 'outer' }]
]
/** The panel as drawn: every row id prefixed with its depth. */
const shape = () => rows().evaluateAll((l) => l.map((e) => `${Number(e.getAttribute('aria-level')) - 1} ${(e as HTMLElement).dataset.layer}`))
/** Drags a row to a height within another row (0 top, 1 bottom), at the indent of the given depth. */
async function dragRow(id: string, to: string, at: number, depth: number, release = true) {
  const p = (await row(id).boundingBox())!, q = (await row(to).boundingBox())!
  await page.mouse.move(p.x + 60, p.y + 14)
  await page.mouse.down()
  await page.mouse.move(q.x + 8 + depth * 12, q.y + q.height * at, { steps: 6 })
  if (release) await page.mouse.up()
}

test('folders nest, collapse and act on everything inside', async () => {
  await open(...NESTED)
  expect(await shape()).toEqual(['0 top', '0 outer', '1 a', '1 inner', '2 b', '2 c', '1 d', '0 low'])
  await page.screenshot({ path: join(out, 'tree.png') })
  await row('inner').click()
  // The folder is one thing, so nothing in it is marked.
  expect(await on()).toEqual(['inner'])
  await expect(props().getByRole('heading', { name: '2 selected' })).toBeVisible()
  await expect(ungroupButton()).toHaveCount(1)
  await expect(groupButton()).toHaveCount(0)
  await expect(row('b')).toHaveCSS('font-weight', '400')
  await expect(row('b')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await row('a').click({ modifiers: ['ControlOrMeta'] })
  expect(await on()).toEqual(['a', 'inner'])
  await row('inner').click({ modifiers: ['ControlOrMeta'] })
  expect(await on()).toEqual(['a'])

  await row('outer').getByLabel('Hide').click()
  await expect(page.locator('[data-element]')).toHaveCount(2)
  await row('outer').getByLabel('Show').click()
  await row('inner').getByLabel('Lock').click()
  const flags = (await read()).elements.map((e) => [e.id, !!e.locked, !!e.hidden])
  expect(flags).toEqual([['low', false, false], ['d', false, false], ['c', true, false], ['b', true, false], ['a', false, false], ['top', false, false]])
  await expect(row('outer').getByLabel('Lock')).toHaveCount(1)
  await row('inner').getByLabel('Unlock').click()

  await row('inner').locator('.name').dblclick()
  await page.keyboard.type('Buttons')
  await page.keyboard.press('Enter')
  await expect(row('inner')).toHaveText('Buttons')
  expect((await read()).groups.find((g) => g.id === 'inner')).toEqual({ id: 'inner', name: 'Buttons', parentId: 'outer' })

  await row('outer').getByLabel('Collapse').click()
  expect(await shape()).toEqual(['0 top', '0 outer', '0 low'])
  await expect(row('outer')).toHaveAttribute('aria-expanded', 'false')
  // Selecting something inside opens the folders above it.
  await page.getByTestId('canvas').click({ position: { x: 20, y: 300 } })
  const b = (await page.locator('[data-element=b]').boundingBox())!
  await page.mouse.dblclick(b.x + 50, b.y + 40)
  await expect(row('b')).toBeVisible()
})

test('the only thing in a folder can be told apart from the folder', async () => {
  await open([rect('a', 0, 0, { groupId: 'g' }), rect('b', 200)], [{ id: 'g', name: 'Lone' }])
  await row('g').click()
  expect(await on()).toEqual(['g'])
  await page.locator('[data-layer=g]').focus()
  await page.keyboard.press('ArrowDown')
  expect(await on()).toEqual(['a'])
  await page.keyboard.press('ArrowUp')
  expect(await on()).toEqual(['g'])
  await row('a').click()
  expect(await on()).toEqual(['a'])
  await page.getByTestId('canvas').click({ position: { x: 20, y: 300 } })
  await page.locator('[data-element=a]').click()
  expect(await on()).toEqual(['g'])
})

test('dragging moves rows into, within and out of folders', async () => {
  await open(...NESTED)
  await dragRow('low', 'inner', 0.5, 0, false)
  await expect(page.getByTestId('layer-drop-folder')).toBeVisible()
  await page.screenshot({ path: join(out, 'tree-into.png') })
  await page.mouse.up()
  expect(await shape()).toEqual(['0 top', '0 outer', '1 a', '1 inner', '2 low', '2 b', '2 c', '1 d'])
  expect((await el('low')).groupId).toBe('inner')

  // At the end of a folder, the indent decides whether the row stays inside.
  await dragRow('low', 'd', 0.95, 1, false)
  await page.screenshot({ path: join(out, 'tree-between.png') })
  await page.mouse.up()
  expect(await shape()).toEqual(['0 top', '0 outer', '1 a', '1 inner', '2 b', '2 c', '1 d', '1 low'])
  await dragRow('low', 'low', 0.95, 0)
  expect(await shape()).toEqual(['0 top', '0 outer', '1 a', '1 inner', '2 b', '2 c', '1 d', '0 low'])
  expect((await el('low')).groupId).toBeUndefined()

  // A whole folder keeps its content, and cannot go into itself.
  await dragRow('inner', 'top', 0.05, 0)
  expect(await shape()).toEqual(['0 inner', '1 b', '1 c', '0 top', '0 outer', '1 a', '1 d', '0 low'])
  await undo()
  await dragRow('outer', 'inner', 0.5, 2)
  expect(await shape()).toEqual(['0 top', '0 outer', '1 a', '1 inner', '2 b', '2 c', '1 d', '0 low'])
  await undo(); await undo(); await undo()
  expect(await canUndo()).toBe(false)

  // The only selected row of a folder leaves it by itself; the folder goes when it is empty.
  await dragRow('b', 'top', 0.05, 0)
  await dragRow('c', 'top', 0.05, 0)
  expect(await shape()).toEqual(['0 b', '0 c', '0 top', '0 outer', '1 a', '1 d', '0 low'])
})

test('makes folders from the selection and moves through the tree by keyboard', async () => {
  await open(...NESTED)
  const make = page.getByLabel('New folder from selection')
  await expect(make).toBeDisabled()
  await row('b').click()
  await row('c').click({ modifiers: ['Shift'] })
  await row('a').click()
  await row('d').click({ modifiers: ['ControlOrMeta'] })
  await make.click()
  await page.keyboard.type('Pair')
  await page.keyboard.press('Enter')
  const pair = rows().filter({ hasText: 'Pair' })
  await expect(pair).toHaveAttribute('aria-level', '2')
  const { groups } = await read(), made = groups.find((g) => g.name === 'Pair')
  expect(made.parentId).toBe('outer')
  expect(await shape()).toEqual(['0 top', '0 outer', `1 ${made.id}`, '2 a', '2 d', '1 inner', '2 b', '2 c', '0 low'])

  await row('outer').focus()
  await page.keyboard.press('ArrowRight')
  await expect(pair).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(pair).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowLeft')
  await expect(row('outer')).toBeFocused()
  await page.keyboard.press('End')
  await expect(row('low')).toBeFocused()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(row('low')).toHaveAttribute('aria-level', '2')
  await expect(row('low')).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await page.keyboard.press('Alt+ArrowUp')
  await page.keyboard.press('Alt+ArrowUp')
  expect(await shape()).toEqual(['0 top', '0 low', '0 outer', `1 ${made.id}`, '1 inner', '2 b', '2 c'])
  await page.keyboard.press('Alt+ArrowDown')
  await expect(row('low')).toHaveAttribute('aria-posinset', '3')
  await expect(row('low')).toBeFocused()
})

test('panels ignore camera moves and stay small with thousands of elements', async () => {
  await open(Array.from({ length: 5000 }, (_, i) => rect(`r${i}`, (i % 100) * 120, Math.floor(i / 100) * 100)))
  expect(await rows().count()).toBeLessThan(100)
  await row('r4999').click()
  // The last layer is reachable.
  await layers().evaluate((p) => { p.scrollTop = p.scrollHeight })
  await expect(row('r0')).toBeInViewport({ ratio: 1 })
  await row('r0').click({ modifiers: ['Shift'] })
  await expect(props().getByRole('heading', { name: '5000 selected' })).toBeVisible()
  await row('r0').click()

  // React hands an element new props every time its component renders, so unchanged props mean no render.
  const renders = await page.evaluate(async () => {
    const canvas = document.querySelector('[data-testid=canvas]')!
    const props = (n: Element) => (n as never as Record<string, unknown>)[Object.keys(n).find((k) => k.startsWith('__reactProps$'))!]
    const panels = ['aside[aria-label=Layers]', 'aside[aria-label=Properties]', '[role=toolbar]', '[role=group][data-ui]'].map((s) => document.querySelector(s)!)
    const world = document.querySelector<HTMLElement>('.world')!
    const before = panels.map(props), at = world.style.transform
    for (let i = 0; i < 5; i++) {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: 7, deltaY: 5, bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 30))
    }
    return { moved: world.style.transform !== at, same: panels.map((p, i) => props(p) === before[i]) }
  })
  expect(renders).toEqual({ moved: true, same: [true, true, true, true] })
})

test('style of new elements, and how the panels look', async () => {
  await open(EVERY)
  await page.getByTestId('canvas').click({ position: { x: 20, y: 300 } })
  await page.screenshot({ path: join(out, 'canvas.png') })
  await page.keyboard.press('p')
  await expect(props().getByLabel('Stroke style')).toHaveCount(0)
  await page.keyboard.press('r')
  await openColor('Fill')
  await props().getByLabel('Fill none').click()
  await type(field('Stroke width'), '6')
  await radio('Stroke style', 'Dashed').click()
  await page.screenshot({ path: join(out, 'new-style.png') })
  const c = (await page.getByTestId('canvas').boundingBox())!
  await page.mouse.move(c.x + 30, c.y + 600)
  await page.mouse.down()
  await page.mouse.move(c.x + 130, c.y + 700, { steps: 4 })
  await page.mouse.up()
  expect((await read()).elements.at(-1)).toMatchObject({ fill: 'none', strokeWidth: 6, dash: 'dashed' })
  await app.resize(820, 520)
  await page.screenshot({ path: join(out, 'small.png') })
})
