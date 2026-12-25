// Pictures of frames, made by the real exporter and shown under the security policy of the real page.
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { App, scratch, until } from './app.mjs'

const EACH = 300
const elements = [0, 1].flatMap((f) => [
  { id: `frame-${f}`, type: 'frame', name: `Screen ${f}`, x: f * 7000, y: 0, w: 6000, h: 6000, rotation: 0, opacity: 1, fill: '#ffffff' },
  ...Array.from({ length: EACH }, (_, i) => ({
    id: `box-${f}-${i}`, type: 'shape', shape: 'rect', x: f * 7000 + 100 + (i % 20) * 290, y: 100 + Math.floor(i / 20) * 380, w: 240, h: 300, rotation: 0, opacity: 1,
    fill: '#2f5bea', stroke: '#111111', strokeWidth: 2, dash: 'solid', radius: 4, text: '', fontSize: 16, color: '#111111', align: 'center'
  }))
])

test('a large board seen from far is shown as pictures, and as elements up close', { timeout: 240_000 }, async () => {
  const dir = scratch(), file = join(dir, 'in.board')
  writeFileSync(file, JSON.stringify({ type: 'canvas-board', version: 1, background: '#f6f7f9', groups: [], elements }))
  const app = await App.start({ args: [file] })
  try {
    const count = (what) => app.eval(`document.querySelectorAll('${what}').length`)
    await until('the board', async () => (await count('.world [data-element]')) > 0)
    await app.eval(`document.querySelector('[aria-label="Zoom to fit"]').click()`)
    await until('the pictures', async () => (await count('.world .picture')) === 2, 60_000)
    assert.equal(await count('.world [data-element]'), 0)
    assert.ok(await app.eval(`[...document.querySelectorAll('.world .picture img')].every((i) => i.complete && i.naturalWidth > 0)`))
    // The picture has the colour of the shapes, so it is not just an empty image.
    assert.ok(await app.eval(`(() => {
      const i = document.querySelector('.world .picture img'), c = Object.assign(document.createElement('canvas'), { width: 200, height: 200 }), g = c.getContext('2d')
      g.drawImage(i, 0, 0, 200, 200)
      const d = g.getImageData(0, 0, 200, 200).data
      let n = 0
      for (let k = 0; k < d.length; k += 4) if (d[k + 2] > 180 && d[k] < 110) n++
      return n
    })()`) > 5000)
    // Up close the elements are there again.
    await app.eval(`document.querySelector('[aria-label^="Reset zoom"]').click()`)
    await until('the elements', async () => (await count('.world .picture')) === 0 && (await count('.world [data-element]')) > 0)
  } finally {
    await app.stop()
    for (const d of [dir, app.data]) rmSync(d, { recursive: true, force: true })
  }
})
