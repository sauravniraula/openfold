import { describe, expect, it } from 'vitest'
import { createBoard } from '../../src/renderer/src/canvas/board'
import { parseBoard, serializeBoard, type TextEl } from '../../src/renderer/src/canvas/model'
import { textCss } from '../../src/renderer/src/canvas/svg'
import { cutSpans, looks, paintSpans, pieces, restyled, shiftSpans, weightsOf, type Span } from '../../src/renderer/src/canvas/text'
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

describe('a maximum number of lines', () => {
  it('is read, and what is damaged falls back', () => {
    expect(read({ maxLines: 2 }).maxLines).toBe(2)
    expect(read({ maxLines: 1e9 }).maxLines).toBe(1000)
    for (const bad of [0, -3, 'x', null, {}, undefined]) expect(read({ maxLines: bad }).maxLines, String(bad)).toBeUndefined()
  })
  it('gives the dots the look of the letter before them', () => {
    const red = { from: 4, to: 7, color: '#ff0000' }
    expect(cutSpans([red], 6)).toEqual([red])
    expect(cutSpans([red], 7)).toEqual([{ ...red, to: 8 }])
    expect(cutSpans([red], 5)).toEqual([{ ...red, to: 6 }])
    expect(cutSpans([red], 4)).toEqual([])
    expect(cutSpans(undefined, 4)).toBeUndefined()
  })
})

describe('parts of a text with a look of their own', () => {
  const bold = (from: number, to: number): Span => ({ from, to, weight: 700 })
  it('are read, and what is damaged falls back', () => {
    expect(read({ spans: [{ from: 0, to: 3, weight: 700, color: '#ff0000', underline: true, strike: true }] }).spans).toEqual([{ from: 0, to: 3, weight: 700, color: '#ff0000', underline: true, strike: true }])
    for (const bad of [null, 'x', {}, [null, 3, 'a'], [{ from: 3, to: 1, weight: 700 }], [{ from: 0, to: 3 }], [{ from: 0, to: 3, underline: 'yes', weight: 'x' }], [{ from: 90, to: 95, strike: true }]]) expect(read({ spans: bad }).spans, JSON.stringify(bad)).toBeUndefined()
    // Out of order, over each other and past the end.
    expect(read({ spans: [{ from: 4, to: 99, strike: true }, { from: -5, to: 5, weight: 700 }] }).spans).toEqual([bold(0, 4), { from: 4, to: 5, weight: 700, strike: true }, { from: 5, to: 7, strike: true }])
    expect(read({ text: 'a👍b', spans: [{ from: 0, to: 2, underline: true }] }).spans).toEqual([{ from: 0, to: 1, underline: true }])
    const e = read({ spans: [bold(0, 3)] })
    expect(parseBoard(serializeBoard([e], '#ffffff')).elements[0]).toEqual(e)
  })
  it('are cut, joined and taken away', () => {
    expect(paintSpans('One two', undefined, 0, 3, { weight: 700 })).toEqual([bold(0, 3)])
    expect(paintSpans('One two', [bold(0, 3)], 3, 7, { weight: 700 })).toEqual([bold(0, 7)])
    expect(paintSpans('One two', [bold(0, 7)], 2, 5, { weight: null })).toEqual([bold(0, 2), bold(5, 7)])
    expect(paintSpans('One two', [bold(0, 7)], 0, 7, { weight: null })).toBeUndefined()
    expect(pieces('One two', [bold(4, 7)]).map((p) => 'One two'.slice(p.from, p.to))).toEqual(['One ', 'two'])
    expect(pieces('', undefined)).toHaveLength(1)
  })
  it.each<[string, string, number | undefined, Span[], Span[] | undefined]>([
    ['one two', 'one more two', undefined, [bold(4, 7)], [bold(9, 12)]],
    ['one two', 'one twos', 8, [bold(4, 7)], [bold(4, 8)]],
    ['one two', 'ones two', 4, [bold(0, 3)], [bold(0, 4)]],
    ['one two', 'xone two', 1, [bold(0, 3)], [bold(0, 4)]],
    ['one two', 'one ', undefined, [bold(4, 7)], undefined],
    ['one two', 'one six', undefined, [bold(4, 7)], [bold(4, 7)]],
    // Of three equal letters the caret tells which one is new.
    ['aab', 'aaab', 1, [bold(1, 2)], [bold(2, 3)]],
    ['aab', 'aaab', 3, [bold(1, 2)], [bold(1, 3)]],
    ['one two', '', 0, [bold(0, 3)], undefined]
  ])('move along from %j to %j', (was, now, caret, spans, expected) => expect(shiftSpans(spans, was, now, caret)).toEqual(expected))
  it('never leave the text, whatever is typed', () => {
    let text = 'the quick brown fox', spans: Span[] | undefined = [bold(4, 9), { from: 10, to: 15, strike: true }], seed = 7
    const next = (n: number) => (seed = (seed * 16807) % 2147483647) % n
    for (let i = 0; i < 500; i++) {
      const a = next(text.length + 1), b = Math.min(text.length, a + next(4)), words = 'ab '.slice(0, next(4)), now = text.slice(0, a) + words + text.slice(b)
      spans = shiftSpans(spans, text, now, a + words.length)
      if (!spans) spans = paintSpans(now, undefined, 0, 3, { weight: 700 })
      text = now
      let at = 0
      for (const s of spans ?? []) { expect(s.from).toBeGreaterThanOrEqual(at); expect(s.to).toBeGreaterThan(s.from); at = s.to }
      expect(at).toBeLessThanOrEqual(text.length)
      expect(pieces(text, spans).map((p) => text.slice(p.from, p.to)).join('')).toBe(text)
    }
  })
  it('show and change like the rest where nothing is selected', () => {
    const e = read({ spans: [bold(0, 3)] })
    expect(looks(e, null)).toMatchObject({ weight: null, color: '#111111', underline: false })
    expect(looks(e, { from: 0, to: 3 }).weight).toBe(700)
    expect(weightsOf(e)).toEqual([700, 400])
    expect(restyled(e, null, { weight: 500 })).toEqual({ weight: 500, spans: undefined })
    expect(restyled(e, { from: 0, to: 3 }, { weight: 400 })).toEqual({ spans: undefined })
    expect(restyled(e, null, { underline: true }).spans).toEqual([{ from: 0, to: 3, weight: 700, underline: true }, { from: 3, to: 7, underline: true }])
  })
  it('follow those of a main component', () => {
    const groups = [{ id: 'm', name: 'M', component: true }, { id: 'i', name: 'M', instance: 'm' }]
    const make = (over: object) => createBoard(file([text({ id: 'a', groupId: 'm', spans: [bold(4, 7)] }), text({ id: 'b', groupId: 'i', source: 'a', y: 100, spans: [bold(4, 7)], ...over })], groups))
    const same = make({})
    same.patch(['a'], (e) => ({ ...e, spans: [bold(0, 3)] }) as never)
    expect((same.get().elements[1] as TextEl).spans).toEqual([bold(0, 3)])
  })
})
