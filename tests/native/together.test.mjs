// The looks, sizes and exports of several features on one board, in the web view of the system and with the real converters.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BOARD, ICON } from '../together.ts'
import { drawnLines, WRAPPED } from '../wrapping.ts'
import { App, scratch, until } from './app.mjs'

const inPage = (app, js) => app.eval(`(() => { ${drawnLines}\nreturn ${js} })()`)
const LAST = [1, 2, 3]
/** Texts that wrap, whole and cut off after one to three lines. */
const CUT = WRAPPED.filter((e) => !/[\u0590-\u05ff\n\t]/.test(e.text)).flatMap((e, i) => [0, ...LAST].map((n) => ({ ...e, id: `${e.id}-${n}`, x: n * 340, y: i * 190, ...(n ? { maxLines: n } : {}) })))
/** The board, with an instance of the second variant that has a width of its own and is on a dark frame. */
const elements = [
  { id: 'dark', type: 'frame', x: 300, y: 0, w: 400, h: 300, rotation: 0, opacity: 1, fill: '#222222', theme: 'dark', clip: true, hideTitle: true, strokeWidths: [0, 0, 4, 0] },
  ...BOARD.elements,
  ...BOARD.elements.filter((e) => e.groupId === 'two').map((e) => ({ ...e, id: `i-${e.id}`, x: e.x + 330, y: e.y - 80, groupId: 'i', source: e.id, ...(e.frameId ? { frameId: `i-${e.frameId}` } : { w: 260, overrides: ['w'] }) }))
]

async function open(board, count) {
  const dir = scratch(), file = join(dir, 'in.board')
  writeFileSync(file, JSON.stringify(board))
  const app = await App.start({ args: [file] })
  const close = async () => { await app.stop(); for (const d of [dir, app.data]) rmSync(d, { recursive: true, force: true }) }
  const save = async (format) => { const to = join(dir, `out.${format}`); await app.menu(`${format.toUpperCase()}…`); await app.choose(to); await until(to, () => existsSync(to) && statSync(to).size > 0); return readFileSync(to) }
  try { await until('the board', async () => (await app.eval(`document.querySelectorAll('[data-element]').length`)) >= count) } catch (e) { await close(); throw e }
  return { app, close, save }
}

test('text that is cut off breaks where the whole text does', { timeout: 240_000 }, async () => {
  const { app, close } = await open({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups: [], elements: CUT }, 1)
  try {
    // Only what is near the window is drawn.
    await app.menu('Zoom to Fit')
    await until('the texts', async () => (await app.eval(`document.querySelectorAll('[data-element] text').length`)) === CUT.length)
    const lines = await inPage(app, `Object.fromEntries([...document.querySelectorAll('[data-element]')].map((e) => [e.dataset.element, drawnLines(e)]))`), wrong = []
    for (const e of CUT) if (e.maxLines) {
      const got = lines[e.id], whole = lines[e.id.replace(/-\d$/, '-0')], texts = got.map((l) => l.text), all = whole.map((l) => l.text), n = e.maxLines
      if (all.length <= n) { if (texts.join('\n') !== all.join('\n')) wrong.push(`${e.id}: changed although it fits`); continue }
      if (texts.length !== n || texts.slice(0, -1).join('\n') !== all.slice(0, n - 1).join('\n')) wrong.push(`${e.id}: ${JSON.stringify(texts)}, whole: ${JSON.stringify(all.slice(0, n))}`)
      const end = texts.at(-1) ?? ''
      if (!end.endsWith('…') || end.length < 2 || !all[n - 1].startsWith(end.slice(0, -1))) wrong.push(`${e.id}: ends in ${end}, whole: ${all[n - 1]}`)
      if (got.some((l) => l.torn || l.right - l.left > e.w + 1.5)) wrong.push(`${e.id}: too wide or in pieces`)
    }
    assert.deepEqual(wrong, [])
  } finally { await close() }
})

test('variants, own sizes, named colors, strokes, clipping and pasted SVG are the same on screen and in every file', { timeout: 240_000 }, async () => {
  const { app, close, save } = await open({ ...BOARD, groups: [...BOARD.groups, { id: 'i', name: 'Row / Hover', instance: 'two' }], elements }, elements.length)
  try {
    const get = (id, js) => app.eval(`(() => { const e = document.querySelector('[data-element="${id}"]'); return ${js} })()`)
    assert.ok(await get('i-two-f', `e.querySelector('path[stroke], rect[width="260"]') !== null`))
    const text = await inPage(app, `drawnLines(document.querySelector('[data-element="i-two-t"]')).map((l) => l.text)`)
    assert.equal(text.length, 2)
    assert.match(text[1], /…$/)
    // On the dark frame the instance has the dark values, also in a part of the text and on the second stroke.
    assert.ok(await get('i-two-t', `!!e.querySelector('text[fill="#eeeeee"]') && !!e.querySelector('tspan[fill="#8fb0ff"][font-weight="700"]') && !!e.querySelector('rect[fill="#8fb0ff"]')`))
    assert.ok(await get('i-two-b', `!!e.querySelector('[stroke="#8fb0ff"]')`))
    // Pasting an icon.
    await app.eval(`(() => { const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(ICON)}); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) })()`)
    await until('the icon', async () => (await app.eval(`document.querySelectorAll('[data-element]').length`)) === elements.length + 2)
    assert.equal(await app.eval(`document.querySelectorAll('[data-element] path[stroke-linejoin="miter"]').length`), 2)
    // With something selected only that is exported.
    await app.key('\u001b', 53)
    await until('nothing to be selected', () => app.eval(`!document.querySelector('[role=treeitem][aria-selected=true]')`))

    const svg = (await save('svg')).toString()
    assert.doesNotMatch(svg, /NaN|undefined|Infinity|>(dark|one|two|Frame)</)
    for (const part of ['#8fb0ff', '#2f5bea', '#eeeeee', '…', 'stroke-linejoin="miter"', 'fill-rule="evenodd"', 'clipPath']) assert.ok(svg.includes(part), part)
    assert.match((await save('pdf')).subarray(0, 5).toString(), /^%PDF-/)
    const png = (await save('png')).toString('base64')
    // The share of clearly different pixels between the SVG as the web view draws it and the PNG of the native converter.
    const off = await app.run(`
      const draw = async (src) => { const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = () => no(new Error('unreadable')); i.src = src }); const c = Object.assign(document.createElement('canvas'), { width: 800, height: 400 }), g = c.getContext('2d'); g.drawImage(i, 0, 0, 800, 400); return g.getImageData(0, 0, 800, 400).data }
      const [a, b] = [await draw('data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(${JSON.stringify(svg)})))), await draw('data:image/png;base64,${png}')]
      let n = 0, blue = 0
      for (let i = 0; i < a.length; i += 4) { if (Math.max(...[0, 1, 2].map((k) => Math.abs(a[i + k] - b[i + k]))) > 100) n++; if (Math.abs(b[i] - 0x8f) + Math.abs(b[i + 1] - 0xb0) + Math.abs(b[i + 2] - 0xff) < 12) blue++ }
      return [n / (a.length / 4), blue]`)
    // Text is drawn with another font in an SVG file.
    assert.ok(off[0] < 0.02, `${off[0]} differs`)
    assert.ok(off[1] > 100, `${off[1]} pixels in the dark accent`)
  } finally { await close() }
})
