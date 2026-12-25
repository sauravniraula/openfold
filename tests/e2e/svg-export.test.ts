import type { Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExportFormat } from '../../src/shared/api'
import { expect, test, type Harness } from './harness'

let app: Harness, page: Page, dir: string
const out = join(__dirname, '../../test-results/svg-export')
// Some tests draw several files, which is slow on a busy machine.
test.setTimeout(150_000)
test.beforeEach(({ app: a, page: p }) => { app = a; page = p; dir = a.dir; mkdirSync(out, { recursive: true }) })

async function open(name: string, content: string) {
  const path = join(dir, name)
  writeFileSync(path, content)
  await app.openFile(path)
  await expect(app.tab()).toContainText(name)
}
const exportAs = (format: ExportFormat) => app.exportAs(format)
/** PNG, and PDF of a board, are converted from exactly the exported SVG. The conversion itself is tested in Rust. */
async function expectConverted(svg: Buffer, ...formats: ('pdf' | 'png')[]) {
  for (const to of formats) {
    await exportAs(to)
    // PNG and PDF are drawn with the font on screen, SVG files with one that every reader has. All else is the same.
    const got = app.converted.at(-1)!, drawn = Buffer.from(got.svg), words = (s: Buffer) => texts(s).join('').replace(/\s/g, '')
    expect(got.to).toBe(to)
    expect(words(drawn)).toBe(words(svg))
    expect(svg.toString()).not.toContain('apple-system')
    expect(got.svg.includes('-apple-system')).toBe(svg.toString().includes('font-family='))
    expect(await xmlError(drawn)).toBeNull()
    expectPlain(drawn)
  }
}

/** What a page looks like in WebKit, at two pixels per CSS pixel. */
async function draw(html: string, width: number, height: number): Promise<Buffer> {
  const p = await page.context().newPage()
  try {
    await p.setViewportSize({ width: Math.ceil(width), height: Math.ceil(height) })
    await p.setContent(html)
    return await p.screenshot({ clip: { x: 0, y: 0, width, height } })
  } finally { await p.close() }
}

const base = { rotation: 0, opacity: 1 }
const text = { text: '', fontSize: 16, color: '#1f2430', align: 'center' as const }
const shape = (id: string, x: number, y: number, w: number, h: number, more: object = {}) =>
  ({ type: 'shape', shape: 'rect', id, x, y, w, h, fill: '#dbe7ff', stroke: '#2f5bea', strokeWidth: 2, dash: 'solid', radius: 0, ...base, ...text, ...more })
const doc = (id: string, x: number, y: number, w: number, h: number, content: string, more: object = {}) =>
  ({ type: 'doc', kind: 'markdown', title: id, id, x, y, w, h, content, ...base, ...more })
const line = (id: string, a: { x: number; y: number }, b: { x: number; y: number }, more: object = {}) =>
  ({ type: 'line', id, a, b, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), stroke: '#1f2430', strokeWidth: 2, dash: 'solid', startArrow: false, endArrow: true, ...base, ...more })
const board = (elements: object[], background = '#f6f7f9') => JSON.stringify({ type: 'canvas-board', version: 1, background, elements })

/**
 * Draws the exported SVG and the HTML export, which the browser lays out by itself, and compares them. Blocks of
 * 8 CSS pixels are averaged so antialiasing does not count. Returns the share of inked blocks that differ, and
 * where the worst one is.
 */
async function compare(svg: Buffer, html: Buffer, name: string) {
  const [, sw, sh] = /<svg[^>]* width="([\d.]+)" height="([\d.]+)"/.exec(svg.toString())!.map(Number)
  // The SVG names only fonts its converter can find, uses weights in hundreds, and wraps code that a page would scroll.
  const css = '<style>.page pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head>'
  const reference = await draw(html.toString().replaceAll('-apple-system, BlinkMacSystemFont, ', '').replace('</head>', css), sw, sh)
  const drawn = await draw(`<!doctype html><body style="margin:0">${svg.toString().slice(svg.indexOf('<svg'))}`, sw, sh)
  const r = await page.evaluate(async ([png, drawn]) => {
    const load = async (src: string) => { const i = new Image(); i.src = src; await i.decode(); return i }
    const p = await load(`data:image/png;base64,${png}`), s = await load(`data:image/png;base64,${drawn}`)
    const w = p.naturalWidth, h = Math.min(p.naturalHeight, s.naturalHeight)
    const canvas = () => Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true })!
    const a = canvas(), b = canvas()
    a.drawImage(p, 0, 0); b.drawImage(s, 0, 0)
    const da = a.getImageData(0, 0, w, h).data, db = b.getImageData(0, 0, w, h).data
    const B = 16, bg = [da[0], da[1], da[2]]
    let ink = 0, bad = 0, worst = { d: 0, x: 0, y: 0 }
    a.fillStyle = '#ff00ff66'
    for (let y = 0; y < h; y += B) for (let x = 0; x < w; x += B) {
      // HTML text sits on whole pixels, so a line may be up to a CSS pixel higher or lower.
      let d = Infinity, inked = false
      for (const dy of [0, -1, 1, -2, 2]) {
        const m = [0, 0, 0], q = [0, 0, 0]
        let count = 0
        for (let j = Math.max(y, -dy); j < Math.min(h, h - dy, y + B); j++) for (let i = x; i < Math.min(w, x + B); i++) {
          const o = (j * w + i) * 4, k = o + dy * w * 4
          count++
          for (let c = 0; c < 3; c++) { m[c] += da[o + c]; q[c] += db[k + c]; inked ||= Math.abs(da[o + c] - bg[c]) > 24 || Math.abs(db[k + c] - bg[c]) > 24 }
        }
        if (count) d = Math.min(d, Math.max(...m.map((v, c) => Math.abs(v - q[c]) / count)))
      }
      if (inked) ink++
      if (d > 14) { bad++; a.fillRect(x, y, B, B) }
      if (d > worst.d) worst = { d: Math.round(d), x: x / 2, y: y / 2 }
    }
    return { ratio: bad / Math.max(1, ink), worst, diff: a.canvas.toDataURL().split(',')[1], raster: b.canvas.toDataURL().split(',')[1] }
  }, [reference.toString('base64'), drawn.toString('base64')])
  writeFileSync(join(out, `${name}.diff.png`), Buffer.from(r.diff, 'base64'))
  writeFileSync(join(out, `${name}.raster.png`), Buffer.from(r.raster, 'base64'))
  console.log(`${name}: ${(r.ratio * 100).toFixed(2)}% of blocks differ, worst ${JSON.stringify(r.worst)}`)
  return { ratio: r.ratio, width: sw, height: sh }
}

const MD = `# Heading with *italic* and \`code\`

A paragraph with **bold**, ~~struck **bold** out~~, [a link with **bold** inside](https://example.com) and \`inline code that is long enough to wrap over the end of a line because it keeps on going\` then more text that wraps.
A soft break and a very long word: ${'abcdefghij'.repeat(14)} end.

- one
  - two
    - three
      - four
- # Big item
- loose

0. zero
1. one

7. seven
8. eight
   1. nested
   2. nested two
9. nine

<ol type="a" start="3"><li>c</li><li value="9">i</li></ol>
<ol type="I"><li>roman</li><li>roman</li></ol>

- [x] done
- [ ] open

| Left | Right | Centre |
|:-----|------:|:------:|
| a | 1 | \`x\` |
| longer cell | 22 | **b** |

\`\`\`js
function f(a) {
\treturn a    + "string" // comment ${'long '.repeat(30)}
    if (x) { y() }
}
\`\`\`

> Quote
> > Nested quote

---

日本語のテキストは単語の間に空白がないので、長い行は文字の間で折り返されます。

Emoji 👩‍👩‍👧‍👦 🇳🇵 👍🏽 end

Mixed שלום עולם, and مرحبا بالعالم in a line.

<p dir="rtl">שלום עולם! זהו משפט ארוך עם hello באמצע (סוגריים).</p>

<details><summary>More</summary>

Hidden body

</details>

H<sub>2</sub>O and x<sup>2</sup>, <kbd>Ctrl</kbd> <mark>marked</mark>

![photo](pic.svg) ![](pic.svg) ![missing picture](nope.png)
`
const PIC = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#0a0"/><circle cx="30" cy="30" r="20" fill="#fff"/></svg>'

const xmlError = (svg: Buffer) => page.evaluate((s) => new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror')?.textContent ?? null, svg.toString())
const texts = (svg: Buffer) => [...svg.toString().matchAll(/<text[^>]*>(.*?)<\/text>/gs)].map((m) => m[1].replace(/<[^>]+>/g, ''))
const layer = (name: string) => page.getByRole('treeitem').filter({ hasText: name })
async function exportFails(format: ExportFormat, message: string) {
  await app.menu(`export-${format}`)
  await expect(page.getByText(message)).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
}

test('a Markdown document looks the same as SVG, PNG and HTML', async () => {
  writeFileSync(join(dir, 'pic.svg'), PIC)
  await open('rich.md', MD)
  const svg = await exportAs('svg'), r = await compare(svg, await exportAs('html'), 'rich')
  expect(r.width).toBe(840)
  expect(r.ratio).toBeLessThan(0.02)
  await expectConverted(svg, 'png')

  expect(await xmlError(svg)).toBeNull()
  const s = svg.toString(), t = texts(svg)
  expect(s).not.toContain('foreignObject')
  // Numbering follows start and value; types follow the list.
  expect(t.filter((v) => /^\w+\.$/.test(v))).toEqual(['0.', '1.', '2.', '3.', '1.', '2.', '4.', 'c.', 'i.', 'I.', 'II.'])
  expect(t.join(' ')).not.toContain('Hidden body')
  expect(t).toContain('missing picture')
  // Emoji made of several code points are never cut in half.
  expect(t.some((v) => v.startsWith('\u200d') || v.endsWith('\u200d'))).toBe(false)
  expect(s).toMatch(/text-decoration="line-through"[^>]*>struck </)
  expectPlain(svg)
  // Colours without blue used to count as transparent. The palette has none behind text, so one is set here.
  await page.addStyleTag({ content: '.markdown-body mark { background: #ffff00 !important }' })
  expect((await exportAs('svg')).toString()).toContain('fill="#ffff00"')
})

/**
 * PDF and PNG are made from this SVG by usvg, which has no CSS layout, no foreignObject and no network.
 * Anything outside this list needs checking there first.
 */
function expectPlain(svg: Buffer) {
  const s = svg.toString()
  const tags = new Set([...s.matchAll(/<([a-zA-Z][\w:]*)/g)].map((m) => m[1])), attrs = new Set([...s.matchAll(/ ([a-zA-Z][\w:-]*)="/g)].map((m) => m[1]))
  const okTags = 'svg g rect circle ellipse line path polygon polyline text tspan image clipPath'.split(' ')
  const okAttrs = ('xmlns width height viewBox x y x1 y1 x2 y2 cx cy r rx ry d points id href transform opacity clip-path preserveAspectRatio fill fill-opacity stroke stroke-opacity stroke-width ' +
    'stroke-linecap stroke-linejoin stroke-dasharray font-family font-size font-weight font-style letter-spacing text-anchor text-decoration text-rendering textLength unicode-bidi xml:space version encoding').split(' ')
  expect([...tags].filter((t) => !okTags.includes(t))).toEqual([])
  expect([...attrs].filter((a) => !okAttrs.includes(a))).toEqual([])
  expect([...s.matchAll(/ href="(.{0,22})/g)].map((m) => m[1]).filter((h) => !/^data:image\/(png|jpeg|gif)/.test(h))).toEqual([])
  expect([...s.matchAll(/ font-weight="([^"]+)"/g)].map((m) => m[1]).filter((w) => !/^[1-9]00$/.test(w))).toEqual([])
  expect(s).not.toMatch(/="(transparent|rgba?\()/)
}

test('wraps long words between whole characters and places mixed-direction text piece by piece', async () => {
  const cjk = '日本語のテキストは単語の間に空白がないので、長い行は文字の間で折り返されます。'.repeat(3), family = '👩‍👩‍👧‍👦'
  await open('scripts.md', `${cjk}\n\n${family.repeat(80)}\n\n${'x'.repeat(300)}\n\n<p dir="rtl">שלום (עולם)! 12</p>`)
  const svg = await exportAs('svg'), t = texts(svg)
  expect(t.join('')).toContain(cjk)
  expect(t.join('')).toContain('x'.repeat(300))
  expect(t.length).toBeGreaterThan(8)
  const pieces = [...svg.toString().matchAll(/<(?:text|tspan) x="([^"]+)"[^>]*>([^<]+)/g)].map((m) => ({ x: Number(m[1]), s: m[2].trim() }))
  expect(pieces.filter((p) => p.s === family).length).toBe(80)
  // Right to left: the first word is furthest right, and brackets are mirrored because each stands alone.
  const x = (s: string) => pieces.find((p) => p.s === s)!.x
  expect(x('שלום')).toBeGreaterThan(x(')'))
  expect(x(')')).toBeGreaterThan(x('עולם'))
  expect(x('עולם')).toBeGreaterThan(x('('))
  expect(x('(')).toBeGreaterThan(x('!'))
  expect(x('!')).toBeGreaterThan(x('12'))
})

test('offers page breaks that never cut a line, a row or an image', async () => {
  // Nothing in the app calls the function yet, so it is loaded on its own.
  await app.load('lib/export.ts', 'exporter')
  const md = `# Title\n\n${'Words that fill lines. '.repeat(60)}\n\n## Section\n\n- one\n- two with \`code\`\n\n| A | B |\n|---|---|\n${`| short | ${'long cell text '.repeat(12)} |\n`.repeat(8)}\n\`\`\`\n${'line of code\n'.repeat(20)}\`\`\`\n\n<img src="data:image/svg+xml;base64,${Buffer.from(PIC).toString('base64')}">\n\nLast`
  const r = await page.evaluate(async (md) => {
    const doc = await (globalThis as unknown as { exporter: typeof import('../../src/renderer/src/lib/export') }).exporter.markdownDocument(md, null, { width: 678, pad: 0 })
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0'
    host.innerHTML = doc.svg.slice(doc.svg.indexOf('<svg'))
    document.body.append(host)
    const spans = (q: string) => [...host.querySelectorAll(q)].map((e) => { const b = e.getBoundingClientRect(); return [b.top, b.bottom, e.textContent!.slice(0, 20)] as const })
    const res = { ...doc, lines: spans('text'), images: spans('image') }
    host.remove()
    return res
  }, md)
  expect(r.width).toBe(678)
  expect(r.lines.length).toBeGreaterThan(40)
  expect(r.images.length).toBe(1)
  // A row reaches from its first cell to the last line of its longest one, which wraps.
  const rows: [number, number, string][] = []
  for (const [top, bottom, text] of r.lines) {
    if (text === 'short') rows.push([top, bottom, `row ${rows.length + 1}`])
    else if (rows.length && /^(long|cell|text)\b/.test(text)) { const row = rows.at(-1)!; row[1] = Math.max(row[1], bottom) }
  }
  expect(rows.length).toBe(8)
  for (const [top, bottom] of rows) expect(bottom - top).toBeGreaterThan(30)
  for (const y of r.breaks) for (const [top, bottom, what] of [...r.lines, ...r.images, ...rows]) expect(y > top + 1 && y < bottom - 1, `break at ${y} cuts "${what}" ${top}-${bottom}`).toBe(false)
  // Headings stay with what follows them.
  for (const title of ['Title', 'Section']) {
    const i = r.lines.findIndex((l) => l[2] === title)
    expect(r.breaks.filter((y) => y > r.lines[i][0] && y < r.lines[i + 1][1])).toEqual([])
  }
  expect(r.breaks).toEqual([...r.breaks].sort((a, b) => a - b))
  expect(r.breaks[0]).toBeGreaterThan(0)
  expect(r.breaks.at(-1)).toBeLessThan(r.height)
  // Dense enough to fill A4 pages.
  expect(Math.max(...r.breaks.map((y, i) => y - (r.breaks[i - 1] ?? 0)))).toBeLessThan(150)
})

test('writes valid XML whatever the text and ids contain', async () => {
  const odd = 'a\u0001b\u000b\u001f\ufffe\ud800 <&>"\' ]]> 👍🏽'
  // The rounded picture gives each card a second clip path, inside its own.
  const code = `${odd}\n\n\`\`\`\n${'x'.repeat(100)}\n\`\`\`\n\n<img src="data:image/svg+xml;base64,${Buffer.from(PIC).toString('base64')}">`
  // Ids that only differ in punctuation must not share a clip path.
  await open('odd.board', board([
    shape('a"<', 0, 0, 200, 80, { text: odd }), { type: 'frame', id: 'f', name: odd, x: 0, y: 100, w: 200, h: 80, fill: '#fff', ...base },
    doc('d.1', 0, 220, 300, 120, code, { title: odd }), doc('d:1', 320, 220, 100, 300, code)
  ], 'not a colour"<'))
  const svg = await exportAs('svg')
  expect(await xmlError(svg)).toBeNull()
  expect(svg.toString()).toContain('ab &lt;&amp;&gt;&quot;&#39; ]]&gt;')
  // An unreadable background becomes the default one, as on screen.
  expect(svg.toString()).toMatch(/<svg[^>]+><rect [^>]*fill="#f6f7f9"/)
  const ids = [...svg.toString().matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
  expect(ids.length).toBe(4)
  expect(new Set(ids).size).toBe(4)

  await open('odd.md', `# ${odd}\n\n${odd}\n\n\`\`\`\n${odd}\n\`\`\``)
  expect(await xmlError(await exportAs('svg'))).toBeNull()
})

test('thick strokes, arrowheads, titles and overflowing text stay inside the exported area', async () => {
  const cases: Record<string, object> = {
    stroke: shape('e', 0, 0, 100, 100, { strokeWidth: 120 }),
    arrow: line('e', { x: 0, y: 0 }, { x: 600, y: 0 }, { strokeWidth: 60, startArrow: true }),
    title: { type: 'frame', id: 'e', name: 'A frame title that is far longer than the frame itself is wide', x: 0, y: 0, w: 60, h: 60, fill: '#ffffff', ...base, rotation: 90 },
    text: shape('e', 0, 0, 60, 30, { text: 'text that overflows its little box by a lot and then some more' })
  }
  for (const [name, el] of Object.entries(cases)) {
    await open(`${name}.board`, board([el], '#ffffff'))
    const svg = await exportAs('svg')
    const edge = await page.evaluate(async (src) => {
      const i = new Image(); i.src = src; await i.decode()
      const w = i.naturalWidth, h = i.naturalHeight
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d')!
      c.drawImage(i, 0, 0)
      const d = c.getImageData(0, 0, w, h).data
      let ink = 0, margin = Infinity
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4] < 200) { ink++; margin = Math.min(margin, x, y, w - 1 - x, h - 1 - y) }
      return { ink, margin }
    }, `data:image/svg+xml;base64,${svg.toString('base64')}`)
    expect(edge.ink, name).toBeGreaterThan(50)
    expect(edge.margin, name).toBeGreaterThanOrEqual(16)
    await expectConverted(svg, 'png', 'pdf')
  }
})

test('keeps long code and wide tables on the page', async () => {
  const row = (s: string) => `|${Array.from({ length: 9 }, (_, i) => `${s}${i}`).join('|')}|`
  await open('wide.md', `${row('LongColumnHeading')}\n${'|---'.repeat(9)}|\n${row('some_long_value')}\n\n\`\`\`\n${'word '.repeat(60)}end\n\`\`\``)
  const svg = await exportAs('svg')
  await expectConverted(svg, 'png')
  await exportAs('pdf')
  expect(app.rendered.at(-1)!.html).toContain('LongColumnHeading8')
  const right = await page.evaluate((s) => {
    const host = document.createElement('div')
    host.innerHTML = s.slice(s.indexOf('<svg'))
    document.body.append(host)
    const x = host.firstElementChild!.getBoundingClientRect().left
    const max = Math.max(...[...host.querySelectorAll('text')].map((t) => t.getBoundingClientRect().right - x))
    host.remove()
    return max
  }, svg.toString())
  expect(right).toBeLessThan(801)
})

test('exports relative images of a saved Markdown file in every format', async () => {
  const red = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 80, height: 40 }), x = c.getContext('2d')!
    x.fillStyle = '#f00'; x.fillRect(0, 0, 80, 40)
    return c.toDataURL().split(',')[1]
  })
  mkdirSync(join(dir, 'my images'))
  writeFileSync(join(dir, 'my images', 'red.png'), Buffer.from(red, 'base64'))
  await open('pic.md', '![red](<my images/red.png>)\n')
  const at = (src: string, x: number, y: number) => page.evaluate(async ([src, x, y]) => {
    const i = new Image(); i.crossOrigin = 'anonymous'; i.src = src as string; await i.decode()
    const c = Object.assign(document.createElement('canvas'), { width: 840, height: 200 }).getContext('2d')!
    c.drawImage(i, 0, 0)
    return [...c.getImageData(x as number, y as number, 1, 1).data]
  }, [src, x, y] as const)
  const svg = await exportAs('svg')
  expect(svg.toString()).toContain('href="data:image/png;base64,')
  expect(svg.toString()).not.toMatch(/preview:|preview\.localhost/)
  expect(await at(`data:image/svg+xml;base64,${svg.toString('base64')}`, 80, 60)).toEqual([255, 0, 0, 255])
  await expectConverted(svg, 'png')
  // The PDF is printed from a page that loads the image from the document's folder.
  await exportAs('pdf')
  const [, src] = /<img[^>]* src="([^"]+)"/.exec(app.rendered.at(-1)!.html)!
  expect(await at(src, 10, 10)).toEqual([255, 0, 0, 255])
})

test('exports only the selection, and explains when there is nothing to export', async () => {
  await open('empty.board', board([]))
  for (const f of ['svg', 'png', 'pdf', 'html'] as const) await exportFails(f, 'There is nothing to export yet.')
  await open('some.board', board([shape('a', 0, 0, 100, 100, { text: 'First' }), shape('b', 400, 0, 100, 100, { text: 'Second' }), shape('c', 0, 400, 100, 100, { text: 'Third', hidden: true })]))
  expect(texts(await exportAs('svg'))).toEqual(['First', 'Second'])
  await layer('Second').click()
  const svg = await exportAs('svg')
  expect(texts(svg)).toEqual(['Second'])
  expect(svg.toString()).toContain('width="166" height="166"')
  await layer('Third').click()
  await exportFails('svg', 'Everything here is hidden')
})

test('a board looks the same as SVG, PNG, PDF and HTML, with nothing cut off', async () => {
  // HTML cards are embedded as pictures of the page, so this test needs real ones.
  await page.exposeFunction('drawPage', async (o: { html: string; width: number; height: number }) => (await draw(o.html, o.width, o.height)).toString('base64'))
  await page.evaluate(() => {
    const { drawPage } = window as unknown as { drawPage: (o: unknown) => Promise<string> }
    window.api.renderPng = async (o) => Uint8Array.from(atob(await drawPage(o)), (c) => c.charCodeAt(0))
  })
  await open('rich.board', board([
    { type: 'frame', id: 'f', name: 'A frame title that is far longer than the frame itself is wide', x: 0, y: 0, w: 120, h: 90, fill: '#ffffff', ...base },
    { type: 'frame', id: 'fr', name: 'Rotated 👩‍👩‍👧‍👦 (שלום) end', x: 700, y: 0, w: 120, h: 90, fill: '#ffffff', ...base, rotation: 90 },
    shape('a', 200, 0, 140, 90, { text: 'Under', groupId: 'g' }),
    shape('b', 260, 40, 140, 90, { fill: '#ffd6d6', opacity: 0.5, rotation: 20, text: 'Over <&> "q"', groupId: 'g' }),
    shape('h', 5000, 5000, 100, 100, { hidden: true, text: 'Secret' }),
    shape('thick', 450, 0, 100, 100, { shape: 'star', strokeWidth: 90, fill: 'transparent' }),
    shape('ov', 0, 300, 60, 30, { text: 'text that overflows its little box by a lot' }),
    line('l', { x: -40, y: 150 }, { x: 400, y: 150 }, { strokeWidth: 24, startArrow: true }),
    line('l2', { x: -40, y: 200 }, { x: 400, y: 260 }, { dash: 'dotted', strokeWidth: 4 }),
    { type: 'draw', id: 'd', x: 450, y: 180, w: 100, h: 60, points: [[0, 0, 0.5], [0.3, 1, 0.5], [0.6, 0, 0.5], [1, 1, 0.5]], stroke: '#0a7', strokeWidth: 12, ...base },
    { type: 'sticky', id: 's', x: 600, y: 160, w: 160, h: 120, fill: '#ffe9a8', ...base, ...text, align: 'left', text: '日本語 שלום 👍🏽 sticky' },
    doc('x.y', 0, 420, 320, 260, `# Card\n\nSome text that wraps around the card.\n\n\`\`\`js\nconst veryLong = "${'z'.repeat(80)}"\n\`\`\`\n\n${'Paragraph of text. '.repeat(40)}`, { title: 'A very long document title that cannot possibly fit in the header of the card' }),
    doc('xy 👩‍👩‍👧‍👦 日本', 360, 420, 320, 260, 'Second card\n\n- a\n- b', { rotation: 10, opacity: 0.6 }),
    doc('html', 720, 420, 320, 260, '<body style="margin:0;background:#def"><div style="width:100%;height:100vh;box-sizing:border-box;border:4px solid red">Hi</div>', { kind: 'html' })
  ]))

  const svg = await exportAs('svg'), r = await compare(svg, await exportAs('html'), 'board')
  expect(r.ratio).toBeLessThan(0.02)
  await expectConverted(svg, 'png', 'pdf')
  expect(await xmlError(svg)).toBeNull()
  // The hidden shape far away neither appears nor stretches the page.
  expect(svg.toString()).not.toContain('Secret')
  expect(r.width).toBeLessThan(1500)
  expectPlain(svg)
  // An emoji sharing a positioned run with other scripts makes usvg draw boxes, or panic.
  expect(/<tspan x="[\d.]+" [^>]*font-family="&#39;Apple Color Emoji&#39;[^>]*>👍🏽<\/tspan>/.test(svg.toString())).toBe(true)
})

test('pieces of a run split around an emoji keep to their own width', async () => {
  await open('run.board', board([{ type: 'sticky', id: 's', x: 0, y: 0, w: 400, h: 120, fill: '#ffe9a8', ...base, ...text, align: 'left', text: '日本語日本語👍🏽日本語' }]))
  const svg = (await exportAs('svg')).toString()
  const pieces = [...svg.matchAll(/<tspan x="([\d.]+)"[^>]* textLength="([\d.]+)"[^>]*>([^<]+)/g)].map((m) => ({ x: Number(m[1]), w: Number(m[2]), s: m[3] }))
  expect(pieces.map((p) => p.s)).toEqual(['日本語日本語', '👍🏽', '日本語'])
  // The converter stretches a piece to this length, so it must end where the next one starts.
  for (const [i, p] of pieces.slice(0, -1).entries()) expect(p.x + p.w, p.s).toBeLessThanOrEqual(pieces[i + 1].x + 1)
})
