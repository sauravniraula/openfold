import type { Page } from '@playwright/test'
import { expect, test, type Harness } from './harness'

const base = { rotation: 0, opacity: 1 }
const words = { fontSize: 16, color: '#000000', align: 'left' }
const shape = (id: string, x: number, y: number, w: number, h: number, extra: object = {}) => ({ ...base, ...words, id, type: 'shape', shape: 'rect', x, y, w, h, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 6, text: '', align: 'center', ...extra })
const text = (id: string, x: number, y: number, w: number, content: string, extra: object = {}) => ({ ...base, ...words, id, type: 'text', x, y, w, h: 22, text: content, ...extra })
const sticky = (id: string, x: number, y: number, content: string, extra: object = {}) => ({ ...base, ...words, id, type: 'sticky', fill: '#ffe58a', x, y, w: 160, h: 160, text: content, ...extra })
const line = (id: string, a: [number, number], b: [number, number], extra: object = {}) => ({ ...base, id, type: 'line', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]), stroke: '#000000', strokeWidth: 4, dash: 'solid', startArrow: false, endArrow: false, ...extra })
const drawing = (id: string, x: number, y: number, w: number, h: number, points: number[][]) => ({ ...base, id, type: 'draw', x, y, w, h, points, stroke: '#000000', strokeWidth: 6 })
const doc = (id: string, kind: 'markdown' | 'html', x: number, y: number, content: string, extra: object = {}) => ({ ...base, id, type: 'doc', kind, title: id, content, x, y, w: 360, h: 260, ...extra })

type Saved = { id: string; type: string; x: number; y: number; w: number; h: number; text: string }

type Shot = { w: number; dark: number[] }
/** Dark pixels of one shot with nothing dark within one device pixel in the other. */
function strays(a: Shot, b: Shot): number {
  const near = new Set(b.dark.flatMap((i) => [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => i + dy * b.w + dx))))
  return a.dark.filter((i) => !near.has(i)).length
}

const TEXTS = {
  plain: 'The quick brown fox jumps over the lazy dog',
  mixed: 'Tab\there  and   spaces 👩‍👩‍👧‍👦👍🏽 漢字かな交じり文は改行できます。averyveryverylongtokenthatbreaks',
  breaks: 'well-known and/or (maybe) e.g. foo-bar-baz—dash\n\n  indented   \nend '
}

test.describe('shapes', () => {
  let app: Harness, page: Page
  test.beforeEach(({ app: a, page: p }) => { app = a; page = p })

  const el = (id: string) => page.locator(`[data-element="${id}"]`)
  const editor = () => page.getByLabel('Element text')
  const all = () => page.locator('[data-element]')
  const undo = () => page.getByRole('button', { name: 'Undo' })
  const tool = (name: string) => app.tool(name)
  async function open(elements: object[]) {
    await app.openBoard(elements)
    await expect(all()).toHaveCount(elements.length)
  }
  async function middle(id: string) {
    const b = (await el(id).boundingBox())!
    return [b.x + b.width / 2, b.y + b.height / 2] as const
  }
  async function edit(id: string) {
    await page.mouse.dblclick(...(await middle(id)))
    await expect(editor()).toBeFocused()
  }
  /** A point relative to the top left corner of the canvas. */
  async function at(x: number, y: number) {
    const b = (await page.getByTestId('canvas').boundingBox())!
    return [b.x + x, b.y + y] as const
  }
  const clickAway = async () => page.mouse.click(...(await at(12, 12)))
  async function drag(from: readonly [number, number], dx: number, dy: number) {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 6 })
    await page.mouse.up()
  }
  const bare = () => page.addStyleTag({ content: '.overlay, .floating { visibility: hidden } [contenteditable] { caret-color: transparent !important } .canvas { background-image: none !important }' })
  /** Dark pixels around an element, as a bitmap that can be compared. */
  async function dark(id: string): Promise<Shot> {
    const b = (await el(id).boundingBox())!, m = 30
    const png = (await page.screenshot({ clip: { x: b.x - m, y: b.y - m, width: b.width + 2 * m, height: b.height + 2 * m } })).toString('base64')
    return page.evaluate(async (png) => {
      const img = new Image()
      img.src = `data:image/png;base64,${png}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width; c.height = img.height
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const d = ctx.getImageData(0, 0, c.width, c.height).data, dark: number[] = []
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) dark.push(i / 4)
      return { w: img.width, dark }
    }, png)
  }

  test('text does not move when editing starts or ends', async () => {
    const els = (['left', 'center', 'right'] as const).flatMap((align, c) => [
      text(`t${c}`, c * 220, 0, 150, TEXTS.mixed, { align, fontSize: 15, h: 122 }),
      sticky(`s${c}`, c * 220, 210, TEXTS.breaks, { align, bold: c === 1 }),
      shape(`r${c}`, c * 220, 440, 150, 100, { align, text: TEXTS.plain, fontSize: [11, 17.3, 23][c], bold: c === 2 }),
      shape(`q${c}`, c * 220, 600, 30, 20, { align, text: 'Tiny', fontSize: 9, shape: 'ellipse' })
    ])
    await steady(els)
  })
  test('text of any weight, line height and spacing does not move either', () => steady((['left', 'center', 'right'] as const).flatMap((align, c) => [
    text(`w${c}`, c * 220, 0, 190, TEXTS.plain, { align, fontSize: 24, h: 96, weight: 650, lineHeight: 1, letterSpacing: -0.032 }),
    text(`l${c}`, c * 220, 150, 190, TEXTS.mixed, { align, fontSize: 14, h: 150, lineHeight: 1.7, letterSpacing: 0.12 }),
    shape(`s${c}`, c * 220, 350, 190, 140, { align, text: TEXTS.breaks, fontSize: 15, weight: 300, lineHeight: 1.1, letterSpacing: 0.05 })
  ]), 0.04))
  test('text with parts of its own look does not move either', () => steady((['left', 'center', 'right'] as const).flatMap((align, c) => [
    text(`p${c}`, c * 220, 0, 190, TEXTS.plain, { align, fontSize: 24, h: 130, spans: [{ from: 4, to: 9, weight: 800 }, { from: 10, to: 30, color: '#2f5bea', underline: true }, { from: 32, to: 38, strike: true }] }),
    text(`q${c}`, c * 220, 150, 190, TEXTS.breaks, { align, fontSize: 15, h: 150, spans: [{ from: 2, to: 25, weight: 600, underline: true }] })
  ]), 0.04))
  /** Compares pictures of each element before and while its text is edited. `most` is the share of dark pixels that may move. */
  async function steady(els: { id: string }[], most = 0.03) {
    await open(els)
    await bare()
    for (const zoom of ['Reset zoom', 'Zoom in', 'Zoom out']) {
      await page.getByLabel(zoom).evaluate((b: HTMLElement) => b.click())
      for (const { id } of els) {
        const before = await dark(id)
        await edit(id)
        await editor().evaluate((t) => getSelection()!.collapse(t, 0))
        const during = await dark(id)
        await page.keyboard.press('Escape')
        await expect(editor()).toHaveCount(0)
        expect(before.dark.length, id).toBeGreaterThan(20)
        const off = Math.max(strays(before, during), strays(during, before)) / before.dark.length
        // WebKit snaps HTML text to device pixels and resamples emoji, which are bitmaps, a little differently in SVG.
        expect.soft(off, `${id} after ${zoom}`).toBeLessThanOrEqual(most)
      }
    }
  }

  test('boxes follow their text while typing', async () => {
    await open([
      shape('s', 0, 0, 120, 40), sticky('n', 200, 0, ''), text('fixed', 0, 250, 150, 'one two three four five six', { h: 44 }),
      text('right', 400, 0, 40, 'Right', { align: 'right' }), text('turned', 200, 300, 52, 'Turned', { rotation: 90 })
    ])
    const long = 'Enough words that they cannot possibly fit inside this small shape at its first size '
    for (const id of ['s', 'n']) {
      await edit(id)
      await page.keyboard.insertText(id === 'n' ? long.repeat(3) : long)
      const [box, t] = [(await el(id).boundingBox())!, (await editor().boundingBox())!]
      expect(t.y).toBeGreaterThanOrEqual(box.y + 11)
      expect(t.y + t.height).toBeLessThanOrEqual(box.y + box.height - 11)
      await page.keyboard.press('Escape')
    }
    // Typing must not blow a box that was narrowed on purpose back up to one line.
    await edit('fixed')
    await page.keyboard.insertText('one two three four five six seven')
    await page.keyboard.press('Escape')
    // Growing keeps the aligned edge in place, also when rotated.
    const right = (await el('right').boundingBox())!, turned = (await el('turned').boundingBox())!
    for (const id of ['right', 'turned']) {
      await edit(id)
      await page.keyboard.insertText('A longer line than before')
      await page.keyboard.press('Escape')
    }
    const right2 = (await el('right').boundingBox())!, turned2 = (await el('turned').boundingBox())!
    expect(right2.width).toBeGreaterThan(right.width + 50)
    expect(right2.x + right2.width).toBeCloseTo(right.x + right.width, 0)
    expect(turned2.height).toBeGreaterThan(turned.height + 50)
    expect(turned2.y).toBeCloseTo(turned.y, 0)
    expect(turned2.x + turned2.width).toBeCloseTo(turned.x + turned.width, 0)
    const els: Saved[] = (await app.saveAs()).elements
    expect(els.find((e) => e.id === 'fixed')!.w).toBe(150)
    expect(els.find((e) => e.id === 'n')!.h).toBeGreaterThan(160)
  })

  test('empty text boxes leave no trace', async () => {
    await open([shape('a', 0, 0, 100, 60), text('old', 0, 120, 60, 'Hello')])
    const place = async () => { await tool('Text'); await page.mouse.click(...(await at(60, 90))); await expect(editor()).toBeFocused() }
    await place()
    await page.keyboard.press('Escape')
    await expect(all()).toHaveCount(2)
    await expect(undo()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled()
    await expect(page.getByLabel('Unsaved changes')).toHaveCount(0)

    // Typed and deleted again, slowly enough for separate undo steps, then straight on to another box.
    await place()
    await page.keyboard.type('ab')
    await page.waitForTimeout(900)
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(900)
    await page.keyboard.press('Backspace')
    await tool('Text')
    await expect(all()).toHaveCount(2)
    await expect(undo()).toBeDisabled()
    await page.mouse.click(...(await at(60, 200)))
    await tool('Text')
    await page.mouse.click(...(await at(60, 300)))
    await expect(all()).toHaveCount(3)
    await expect(editor()).toBeFocused()
    await page.keyboard.type('kept')
    await page.keyboard.press('Escape')
    await undo().click()
    await expect(all()).toHaveCount(2)
    await expect(undo()).toBeDisabled()

    // Emptying existing text removes it, and one undo brings the words back.
    await edit('old')
    await page.keyboard.press('Backspace')
    await clickAway()
    await expect(all()).toHaveCount(1)
    await undo().click()
    await expect(el('old')).toContainText('Hello')
    await expect(undo()).toBeDisabled()
  })

  test('typing past the edge pans the canvas', async () => {
    await open([shape('a', 0, 0, 100, 60)])
    const canvas = page.getByTestId('canvas'), b = (await canvas.boundingBox())!
    await page.mouse.dblclick(b.x + 60, b.y + b.height - 90)
    await expect(editor()).toBeFocused()
    for (let i = 0; i < 8; i++) { await page.keyboard.type(`line ${i}`); await page.keyboard.press('Enter') }
    await expect.poll(() => canvas.evaluate((c) => [c.scrollLeft, c.scrollTop])).toEqual([0, 0])
    const t = (await editor().boundingBox())!, outline = (await page.locator('.overlay .outline').first().boundingBox())!
    expect(t.y + t.height).toBeLessThanOrEqual(b.y + b.height + 4)
    // One line per line typed: a new box grows sideways rather than wrapping. The outline's own width adds a little.
    expect(t.height).toBeCloseTo(9 * 27, 0)
    expect(Math.abs(outline.y - t.y)).toBeLessThan(4)
  })

  test('straight lines and dots are visible', async () => {
    await open([
      line('across', [0, 0], [120, 0]), line('down', [200, 0], [200, 120]), line('arrow', [0, 60], [120, 60], { dash: 'dashed', endArrow: true }),
      drawing('dot', 300, 50, 0.01, 0.01, [[0, 0, 0.5]]), drawing('flat', 0, 150, 120, 0.01, [[0, 0, 0.5], [0.5, 0, 0.5], [1, 0, 0.5]])
    ])
    await bare()
    for (const id of ['across', 'down', 'arrow', 'dot', 'flat']) expect((await dark(id)).dark.length, id).toBeGreaterThan(60)
  })

  test('moving one element leaves the others untouched', async () => {
    await open([shape('a', 0, 0, 100, 60, { text: 'A' }), shape('b', 200, 0, 100, 60, { text: 'B' }), sticky('c', 0, 200, 'C')])
    await bare()
    await page.evaluate(() => {
      const seen = ((window as any).seen = new Set<string>())
      new MutationObserver((list) => list.forEach((m) => seen.add(`${(m.target as Element).closest?.('[data-element]')?.getAttribute('data-element') ?? 'world'}:${m.type}:${m.attributeName}`)))
        .observe(document.querySelector('.world')!, { subtree: true, childList: true, attributes: true, characterData: true })
    })
    await drag(await middle('a'), 40, 90)
    expect(await page.evaluate(() => [...(window as any).seen].filter((s) => !s.startsWith('world')))).toEqual(['a:attributes:style'])
  })

  test('cards keep their page, and Escape or a click elsewhere ends editing', async () => {
    const html = '<body style="margin:0"><button onclick="this.textContent=\'Count \'+(window.n=(window.n||0)+1)">Start</button></body>'
    await open([doc('page', 'html', 0, 0, html), doc('note', 'markdown', 400, 0, `# Note\n\n${'- item\n'.repeat(60)}`), shape('z', 0, 300, 100, 60)])
    const button = page.frameLocator('.html-preview').getByRole('button'), card = el('page').locator('.doc-card')
    const active = page.locator('.doc-card.active')
    await page.mouse.dblclick(...(await middle('page')))
    await button.click()
    await expect(button).toHaveText('Count 1')
    // A page reports Escape to the app; nothing else it sends is acted on.
    const frame = page.frames().find((f) => /preview/.test(f.url()))!
    await frame.evaluate(() => parent.postMessage('other', '*'))
    await expect(active).toHaveCount(1)
    await frame.evaluate(() => parent.postMessage('canvas:escape', '*'))
    await expect(active).toHaveCount(0)

    const head = (await card.locator('header').boundingBox())!
    await drag([head.x + 80, head.y + 15], 30, 60)
    await page.getByRole('button', { name: 'Bring to front' }).click()
    await page.getByRole('button', { name: 'Send to back' }).click()
    await expect(button).toHaveText('Count 1')

    // Looking at the source keeps the page; changing it reloads once editing ends.
    await card.getByRole('button', { name: 'Edit source' }).click()
    await expect(card.locator('.cm-content')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(active).toHaveCount(0)
    await expect(button).toHaveText('Count 1')
    await card.getByRole('button', { name: 'Edit source' }).click()
    await card.locator('.cm-content').fill('<button>Changed</button>')
    await clickAway()
    await expect(active).toHaveCount(0)
    await expect(button).toHaveText('Changed')
    await undo().click()
    await expect(button).toHaveText('Start')

    // Long notes can be scrolled and selected in place.
    const note = el('note')
    await note.getByRole('button', { name: 'Scroll and select text' }).click()
    await page.mouse.move(...(await middle('note')))
    await page.mouse.wheel(0, 300)
    await expect.poll(() => note.locator('.doc-scroll').evaluate((d) => d.scrollTop)).toBeGreaterThan(100)
    await note.locator('li').nth(20).dblclick({ position: { x: 12, y: 8 } })
    expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe('item')
    await page.keyboard.press('Escape')
    await expect(active).toHaveCount(0)
    expect(await page.evaluate(() => getSelection()!.toString())).toBe('')

    // Choosing another layer ends editing too.
    await note.getByRole('button', { name: 'Edit source' }).click()
    await expect(active).toHaveCount(1)
    await page.getByRole('complementary', { name: 'Layers' }).getByText('Rectangle').click()
    await expect(active).toHaveCount(0)
  })

  test('exported SVG is well-formed whatever the text contains', async () => {
    await open([text('a', 0, 0, 300, 'Nul \u0000 bell \u0007 <b>&amp; "quotes" \ttab\n漢字 👩‍👩‍👧‍👦 e\u0301 1️⃣'), shape('b', 0, 100, 200, 80, { text: ']]>\u001b', dash: 'dotted' }), line('c', [0, 250], [200, 250], { endArrow: true, dash: 'dashed' })])
    const svg = (await app.exportAs('svg')).toString()
    const parsed = await page.evaluate((svg) => {
      const d = new DOMParser().parseFromString(svg, 'image/svg+xml')
      return { errors: d.querySelectorAll('parsererror').length, text: [...d.querySelectorAll('tspan')].map((t) => t.textContent) }
    }, svg)
    // Emoji are placed on their own, because the PDF and PNG converter cannot draw them inside other text.
    expect(parsed).toEqual({ errors: 0, text: ['Nul  bell  <b>&amp; "quotes"', 'tab', '漢字', '👩‍👩‍👧‍👦', 'e\u0301 ', '1️⃣', ']]>'] })
  })

  test('locked cards cannot be edited', async () => {
    await open([doc('note', 'markdown', 0, 0, 'Fixed', { locked: true })])
    await expect(el('note').getByRole('button', { name: 'Edit source' })).toBeDisabled()
    await expect(el('note').getByRole('button', { name: 'Open large editor' })).toBeDisabled()
  })
})
