import { expect, test, type Harness } from './harness'
import { WRAPPED, wrongLines } from '../wrapping'

const LONG = 'The quick brown fox jumps over the lazy dog'
const words = (id: string, x: number, more: object = {}) => ({ id, type: 'text', x, y: 0, w: 420, h: 27, text: LONG, fontSize: 20, align: 'left', color: '#1f2430', rotation: 0, opacity: 1, ...more })
const pick = async (app: Harness, x: number, y = 12) => { const p = await app.at(x, y); await app.page.mouse.click(p.x, p.y) }
const props = (app: Harness) => app.page.getByRole('complementary', { name: 'Properties' })
const type = async (app: Harness, label: string, value: string) => { const f = props(app).getByLabel(label, { exact: true }); await f.fill(value); await f.press('Enter') }
const first = async (app: Harness) => (await app.saveAs()).elements[0]

test('sets weight, line height and letter spacing, and refits the text', async ({ app }) => {
  await app.openBoard([words('a', 0, { text: `${LONG}\n${LONG}`, h: 54 })])
  await pick(app, 20)
  const before = await first(app)
  await type(app, 'Text weight', '650')
  await type(app, 'Line height', '1')
  await type(app, 'Letter spacing', '10')
  const after = await first(app)
  expect(after).toMatchObject({ weight: 650, bold: true, lineHeight: 1, letterSpacing: 0.1, h: 40 })
  expect(after.w).toBeGreaterThan(before.w)
  const el = app.page.locator('[data-element=a] text')
  await expect(el).toHaveAttribute('font-weight', '650')
  await expect(el).toHaveAttribute('letter-spacing', '2')
  await expect(props(app).getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
  await props(app).getByRole('button', { name: 'Bold' }).click()
  expect(await first(app)).not.toHaveProperty('weight')
  for (let i = 0; i < 4; i++) await app.menu('undo')
  expect(await first(app)).toEqual(before)
  // The arrow keys go to the next usual value.
  await props(app).getByLabel('Text weight').press('ArrowUp')
  await props(app).getByLabel('Line height').press('ArrowDown')
  expect(await first(app)).toMatchObject({ weight: 500, lineHeight: 1.3 })
})

test('every line of plain centred text lies in the middle, also where it wraps', async ({ app, page }) => {
  const widths = [96, 98, 136, 150, 202, 250, 314]
  await app.openBoard(widths.map((w, i) => words(`c${i}`, 0, { y: i * 200, w, h: 180, align: 'center', fontSize: 13 })))
  for (const [i, w] of widths.entries()) {
    const at = await page.locator(`[data-element=c${i}] tspan`).evaluateAll((all) => all.map((t) => Number(t.getAttribute('x'))))
    expect(at.length).toBeGreaterThan(0)
    expect(at, `${w} wide`).toEqual(at.map(() => w / 2))
  }
})

test('spaced text is as wide and in the same place in the drawing as its box says', async ({ app, page }) => {
  await app.openBoard((['left', 'center', 'right'] as const).map((align, i) => words(`t${i}`, 0, { y: i * 60, w: 600, align, letterSpacing: 0.2, weight: 700 })))
  const box = (i: number) => page.locator(`[data-element=t${i}] text`).evaluate((t: SVGTextElement) => { const n = t.getNumberOfChars(), a = t.getExtentOfChar(0), b = t.getExtentOfChar(n - 1); return [a.x, b.x + b.width] })
  const [left, center, right] = [await box(0), await box(1), await box(2)], wide = left[1] - left[0]
  expect(Math.abs(left[0])).toBeLessThan(0.5)
  // The space after the last letter counts, as it does while the text is edited.
  expect(Math.abs(center[0] - (600 - wide - 4) / 2)).toBeLessThan(0.6)
  expect(Math.abs(right[0] - (600 - wide - 4))).toBeLessThan(0.6)
})

test('spaced text keeps its kerning in the drawing', async ({ app, page }) => {
  // Each of these pairs moves closer together.
  await app.openBoard([words('a', 0, { text: 'To Yo Av We. fox', fontSize: 80, w: 900, h: 108, letterSpacing: -0.03 })])
  const { drawn, real } = await page.evaluate(() => {
    const spans = [...document.querySelectorAll<SVGTSpanElement>('[data-element=a] tspan')], drawn = spans.flatMap((s) => Array.from({ length: s.getNumberOfChars() }, (_, i) => s.getStartPositionOfChar(i).x))
    const c = document.createElement('canvas').getContext('2d')!, text = 'To Yo Av We. fox', font = getComputedStyle(spans[0]).fontFamily
    c.font = `400 80px ${font}`
    const alone = [...text].map((t) => c.measureText(t).width)
    return { drawn, real: [...text].map((_, i) => c.measureText(text.slice(0, i + 1)).width - alone[i] - 2.4 * i) }
  })
  expect(drawn).toHaveLength(real.length)
  drawn.forEach((x, i) => expect(Math.abs(x - real[i]), `letter ${i}`).toBeLessThan(0.1))
  expect(await page.locator('[data-element=a] tspan').count()).toBeGreaterThan(3)
  // Files use another font for this text, so there nothing may hold on to these places.
  expect((await app.exportAs('svg')).toString().match(/<tspan/g)).toHaveLength(1)
  await app.exportAs('png')
  expect(app.converted.at(-1)!.svg.match(/<tspan/g)!.length).toBeGreaterThan(3)
})

test('a font without the weight shows the closest one, on screen and in files', async ({ app }) => {
  await app.openBoard([words('a', 0)])
  await app.call('change_fonts', { action: 'add_google', font: 'Lobster' })
  const weights = async () => (await app.exportAs('svg')).toString().match(/font-weight:\d+/g)
  for (const [weight, file] of [[500, 400], [650, 700], [900, 700]]) {
    await app.call('update_elements', { updates: [{ ids: ['a'], font: 'Lobster', font_weight: weight }] })
    expect(await weights(), `${weight}`).toEqual([`font-weight:${file}`])
    await expect(app.page.locator('[data-element=a] text')).toHaveCSS('font-synthesis', /none/)
  }
})

const TEXT = 'Read the guide first'
const editor = (app: Harness) => app.page.getByLabel('Element text')
const edit = async (app: Harness) => { const p = await app.at(20, 12); await app.page.mouse.dblclick(p.x, p.y); await expect(editor(app)).toBeFocused() }
/** Selects a part of the text the way a person does with the keyboard. */
const choose = async (app: Harness, from: number, to: number) => {
  await editor(app).evaluate((t) => getSelection()!.collapse(t, 0))
  for (let i = 0; i < from; i++) await app.page.keyboard.press('ArrowRight')
  for (let i = from; i < to; i++) await app.page.keyboard.press('Shift+ArrowRight')
  expect(await app.page.evaluate(() => getSelection()!.toString())).toBe(TEXT.slice(from, to))
}
const press = (app: Harness, name: string) => props(app).getByRole('button', { name, exact: true }).click()

test('gives a part of a text its own look, and it stays one text', async ({ app, page }) => {
  await app.openBoard([words('a', 0, { text: TEXT, w: 300 })])
  await edit(app)
  await choose(app, 9, 14)
  await press(app, 'Bold')
  await press(app, 'Underline')
  // The selection survives both, so the next change is for the same words.
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('guide')
  await props(app).getByRole('button', { name: 'Text color' }).click()
  await page.getByRole('textbox', { name: 'Text hex' }).fill('#2f5bea')
  await page.getByRole('textbox', { name: 'Text hex' }).press('Enter')
  const link = { from: 9, to: 14, weight: 600, color: '#2f5bea', underline: true }
  let e = await first(app)
  expect(e).toMatchObject({ text: TEXT, color: '#1f2430', spans: [link] })
  expect(e).not.toHaveProperty('weight')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  // On the canvas and in files alike: the words in their own look and a line below them.
  const el = page.locator('[data-element=a]')
  await expect(el.locator('tspan', { hasText: 'guide' })).toHaveAttribute('font-weight', '600')
  await expect(el.locator('tspan', { hasText: 'guide' })).toHaveAttribute('fill', '#2f5bea')
  await expect(el.locator('rect[fill="#2f5bea"]')).toHaveCount(1)
  const [word, line] = [(await el.locator('tspan', { hasText: 'guide' }).evaluate((t: SVGTSpanElement) => { const a = t.getExtentOfChar(0), b = t.getExtentOfChar(4); return [a.x, b.x + b.width] })), await el.locator('rect[fill="#2f5bea"]').evaluate((r: SVGRectElement) => [r.x.baseVal.value, r.x.baseVal.value + r.width.baseVal.value])]
  word.forEach((x, i) => expect(Math.abs(x - line[i])).toBeLessThan(0.6))
  await app.exportAs('png')
  expect(app.converted.at(-1)!.svg).toContain('fill="#2f5bea"')

  // Undo goes through the changes one by one.
  await app.menu('undo')
  await app.menu('undo')
  e = await first(app)
  expect(e.spans).toEqual([{ from: 9, to: 14, weight: 600 }])
  await app.menu('undo')
  expect(await first(app)).not.toHaveProperty('spans')
})

test('typing around and inside a part keeps the look with its words', async ({ app, page }) => {
  await app.openBoard([words('a', 0, { text: TEXT, w: 300, spans: [{ from: 9, to: 14, weight: 700 }] })])
  await edit(app)
  await choose(app, 0, 0)
  await page.keyboard.type('So ')
  expect(await first(app)).toMatchObject({ text: `So ${TEXT}`, spans: [{ from: 12, to: 17, weight: 700 }] })
  for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.type('s')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('X')
  expect(await first(app)).toMatchObject({ text: 'So Read the guide first'.replace('guide', 'guideXs'), spans: [{ from: 12, to: 19, weight: 700 }] })
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  await page.keyboard.type('new')
  const e = await first(app)
  expect(e.text).toBe('So Read the guide\nnews first')
  // What the editor shows is what is stored, in the same look.
  expect(await editor(app).evaluate((t: HTMLElement) => t.innerText.replace(/\n$/, ''))).toBe(e.text)
  expect(await editor(app).locator('span').evaluateAll((l) => l.map((s) => [s.textContent, getComputedStyle(s).fontWeight]))).toEqual([['So Read the ', '400'], ['guide\nnews', '700'], [' first', '400']])
})

test('keyboard shortcuts, plain pasting, line breaks and undo work while editing', async ({ app, page }) => {
  await app.openBoard([words('a', 0, { text: TEXT, w: 300 })])
  await edit(app)
  await choose(app, 0, 4)
  await page.keyboard.press('ControlOrMeta+b')
  await page.keyboard.press('ControlOrMeta+u')
  await page.keyboard.press('ControlOrMeta+Shift+x')
  expect((await first(app)).spans).toEqual([{ from: 0, to: 4, weight: 600, underline: true, strike: true }])
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('ControlOrMeta+z')
  expect((await first(app)).spans).toEqual([{ from: 0, to: 4, weight: 600 }])
  await expect(editor(app)).toBeFocused()
  // Pasted words take the look around them, and no styles of their own.
  await editor(app).evaluate((t) => {
    getSelection()!.collapse(t, 0)
    const data = new DataTransfer(); data.setData('text/plain', 'A\r\nB '); data.setData('text/html', '<b>A</b>')
    t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  expect(await first(app)).toMatchObject({ text: `A\nB ${TEXT}`, spans: [{ from: 0, to: 8, weight: 600 }] })
  // At the end, Enter opens a line that is shown before anything is on it.
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  expect((await first(app)).text).toBe(`A\nB ${TEXT}\n`)
  await page.keyboard.type('end')
  expect((await first(app)).text).toBe(`A\nB ${TEXT}\nend`)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('over')
  expect((await first(app)).text).toBe('over')
})

test('an app can write and read text in parts', async ({ app }) => {
  await app.newCanvas()
  const runs = [{ text: 'Read ' }, { text: 'the guide', underline: true, text_color: '#2f5bea' }, { text: ' now', font_weight: 700, strikethrough: true }]
  const { created: [{ id }] } = await app.call('create_elements', { elements: [{ type: 'text', x: 0, y: 0, text_runs: runs, font_size: 20 }] })
  const get = async () => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
  expect(await get()).toMatchObject({ text: 'Read the guide now', text_runs: runs })
  // Other words keep the parts that are still there.
  await app.call('update_elements', { updates: [{ ids: [id], text: 'Please read the guide now' }] })
  expect((await get()).text_runs.slice(-2)).toEqual([runs[1], runs[2]])
  await app.call('update_elements', { updates: [{ ids: [id], text_runs: [{ text: 'Plain' }] }] })
  expect(await get()).not.toHaveProperty('text_runs')
  expect((await get()).text).toBe('Plain')
})

test('shows a number of lines and ends in dots, and keeps all of the text', async ({ app, page }) => {
  await app.openBoard([words('a', 0, { w: 150, h: 81 })])
  const drawn = async () => (await page.locator('[data-element=a] tspan').allTextContents()).join('|')
  const all = await drawn(), before = await first(app)
  expect(all).not.toContain('…')
  await pick(app, 20)
  const lines = props(app).getByLabel('Maximum lines')
  await expect(lines).toHaveValue('')
  await type(app, 'Maximum lines', '2')
  expect(await first(app)).toMatchObject({ text: LONG, maxLines: 2, w: 150, h: 54 })
  expect(await drawn()).toMatch(/[a-z]…$/)
  // The dots fit in the width as well.
  expect(await page.locator('[data-element=a] text').evaluate((t: SVGTextElement) => t.getBBox().width)).toBeLessThanOrEqual(150.5)
  expect(String(await app.exportAs('svg'))).toContain('…')
  for (const format of ['png', 'pdf'] as const) { await app.exportAs(format); expect(app.converted.at(-1)!.svg).toContain('…') }
  // While it is edited, all of it is there.
  await edit(app)
  expect(await editor(app).evaluate((t: HTMLElement) => t.innerText.replace(/\n$/, ''))).toBe(LONG)
  await page.keyboard.press('Escape')
  expect(await first(app)).toMatchObject({ text: LONG, h: 54 })
  // A copy has it too, and emptying the field shows everything again.
  await app.paste({ text: (await app.copy())! })
  expect((await app.saveAs()).elements.map((e: { maxLines?: number }) => e.maxLines)).toEqual([2, 2])
  await app.menu('undo')
  await pick(app, 20)
  await type(app, 'Maximum lines', '')
  expect(await first(app)).toEqual({ ...before, h: (await first(app)).h })
  expect(await drawn()).toBe(all)
})

test('cutting works for line breaks, shapes, mixed styles and text that fits', async ({ app, page }) => {
  await app.openBoard([
    words('a', 0, { text: 'One\nTwo\nThree', maxLines: 2 }), words('b', 0, { y: 100, text: 'One\n\nThree', maxLines: 2 }), words('c', 0, { y: 200, text: 'One\nTwo', maxLines: 2 }),
    words('d', 0, { y: 300, w: 120, maxLines: 1, spans: [{ from: 0, to: LONG.length, weight: 700, underline: true }] }), words('e', 0, { y: 400, w: 120, text: 'Unbreakablewordthatgoeson', maxLines: 1 }),
    { ...words('s', 600), type: 'shape', shape: 'rect', w: 140, h: 90, fill: '#ffffff', stroke: '#000000', strokeWidth: 1, dash: 'solid', radius: 0, maxLines: 1 }
  ])
  const drawn = async (id: string) => (await page.locator(`[data-element=${id}] tspan`).allTextContents()).join('|')
  expect(await drawn('a')).toBe('One|Two…')
  expect(await drawn('b')).toBe('One|…')
  expect(await drawn('c')).toBe('One|Two')
  for (const id of ['d', 'e', 's']) expect(await drawn(id), id).toMatch(/^\w.*…$/)
  await expect(page.locator('[data-element=d] tspan').last()).toHaveAttribute('font-weight', '700')
  const get = async (id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
  expect(await get('a')).toMatchObject({ text: 'One\nTwo\nThree', max_lines: 2 })
  await app.call('update_elements', { updates: [{ ids: ['a'], max_lines: 0 }] })
  expect(await get('a')).not.toHaveProperty('max_lines')
  expect(await drawn('a')).toBe('One|Two|Three')
  const { created: [{ id }] } = await app.call('create_elements', { elements: [{ type: 'text', x: 0, y: 600, width: 100, text: LONG, font_size: 20, max_lines: 1 }] })
  expect(await get(id)).toMatchObject({ text: LONG, max_lines: 1, height: 27 })
})

test('parts of a main component find their words in an instance with other words', async ({ app }) => {
  const groups = [{ id: 'm', name: 'M', component: true }, { id: 'i', name: 'M', instance: 'm' }], spans = [{ from: 4, to: 7, weight: 700 }]
  await app.openBoard([words('a', 0, { groupId: 'm', text: 'One two', spans }), words('b', 0, { y: 100, groupId: 'i', source: 'a', text: 'One and two', overrides: ['text'] })], groups)
  await app.call('update_elements', { updates: [{ ids: ['a'], text_color: '#ff0000' }] })
  const b = async () => (await app.saveAs()).elements.find((e: { id: string }) => e.id === 'b')
  expect(await b()).toMatchObject({ text: 'One and two', color: '#ff0000', spans: [{ from: 8, to: 11, weight: 700 }] })
  // Its own look for a part stays with the words it was given for.
  await app.call('update_elements', { updates: [{ ids: ['b'], text_runs: [{ text: 'One', underline: true }, { text: ' and two' }] }] })
  await app.call('update_elements', { updates: [{ ids: ['a'], text_runs: [{ text: 'One two' }] }] })
  expect((await b())!.spans).toEqual([{ from: 0, to: 3, underline: true }])
})

test('text wraps on the canvas and in files where it does in the editor', async ({ app, page }) => {
  await app.openBoard(WRAPPED)
  await expect(page.locator('[data-element] text')).toHaveCount(WRAPPED.length)
  const svg = (await app.exportAs('svg')).toString()
  await app.exportAs('png')
  const converted = app.converted.at(-1)!.svg
  for (const file of [svg, converted]) {
    expect(await page.evaluate((s) => new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror')?.textContent ?? null, file)).toBeNull()
    expect(await wrongLines((js) => page.evaluate(js), file)).toEqual([])
  }
})
