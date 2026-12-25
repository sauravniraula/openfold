import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { parseBoard, serializeBoard, type TextEl } from '../../src/renderer/src/canvas/model'
import { textCss } from '../../src/renderer/src/canvas/svg'
import { faceFor } from '../../src/renderer/src/lib/fonts'

const text = (more: object = {}) => ({ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 27, rotation: 0, opacity: 1, text: 'One two', fontSize: 20, color: '#111111', align: 'left', ...more })
const file = (elements: object[], groups: object[] = []) => JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', elements, groups })
const read = (more: object) => parseBoard(file([text(more)])).elements[0] as TextEl

describe('weight, line height and letter spacing', () => {
  it('are kept, and what is damaged falls back', () => {
    expect(read({ weight: 650, lineHeight: 1.06, letterSpacing: -0.032 })).toMatchObject({ weight: 650, lineHeight: 1.06, letterSpacing: -0.032 })
    for (const bad of ['x', null, NaN, {}]) {
      const e = read({ weight: bad, lineHeight: bad, letterSpacing: bad })
      expect([e.weight, e.lineHeight, e.letterSpacing]).toEqual([undefined, undefined, undefined])
    }
    expect(read({ weight: 1e9, lineHeight: 0, letterSpacing: -50 })).toMatchObject({ weight: 1000, lineHeight: 0.5, letterSpacing: -1 })
  })
  it('of old files stay as they were', () => {
    expect(textCss(read({}))).toMatchObject({ font: expect.stringMatching(/^400 20px\/1\.35 /), letterSpacing: '0px' })
    expect(textCss(read({ bold: true })).font).toMatch(/^600 20px\/1\.35 /)
    expect(textCss(read({ bold: 'yes' })).font).toMatch(/^400 /)
  })
  it('are written so that older versions still show bold', () => {
    const saved = (more: object) => JSON.parse(serializeBoard([read(more)], '#ffffff')).elements[0]
    expect(saved({ bold: true })).toMatchObject({ bold: true, weight: 600 })
    expect(saved({ weight: 700 })).toMatchObject({ bold: true, weight: 700 })
    expect(saved({ weight: 500 })).not.toHaveProperty('bold')
    // The weight counts, whatever is next to it.
    expect(read({ weight: 300, bold: true }).weight).toBe(300)
  })
  it('are overrides of an instance, also from a file that calls it bold', () => {
    const main = text({ id: 'a', groupId: 'm' }), part = text({ id: 'b', groupId: 'i', source: 'a', y: 100, bold: true, overrides: ['bold'] })
    const b = createBoard(file([main, part], [{ id: 'm', name: 'M', component: true }, { id: 'i', name: 'M', instance: 'm' }]))
    expect(b.get().elements[1]).toMatchObject({ weight: 600, overrides: ['weight'] })
    expect(JSON.parse(b.serialize()).elements[1].overrides).toEqual(['weight', 'bold'])
  })
})

describe('the file taken for a weight a font does not have', () => {
  const faces = (...list: number[]) => list.map((w) => ({ from: w, to: w }))
  it.each([[[400, 700], 600, 700], [[400, 700], 500, 400], [[400, 500, 700], 450, 500], [[300, 700], 400, 300], [[500, 700], 400, 500], [[400, 700], 900, 700], [[400, 700], 100, 400], [[100, 400], 300, 100], [[800], 400, 800]])('of %j for %i is %i', (list, weight, found) => {
    expect(faceFor(faces(...list), weight)!.from).toBe(found)
  })
  it('is a variable one when that covers it', () => {
    expect(faceFor([{ from: 700, to: 700 }, { from: 100, to: 900 }], 650)).toEqual({ from: 100, to: 900 })
  })
})
