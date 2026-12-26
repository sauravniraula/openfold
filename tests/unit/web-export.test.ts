import { describe, expect, it } from 'vitest'
import { facesIn, paginate, scaleFor, withBase } from '../../src/renderer/src/web/export'

describe('pages of a tall drawing', () => {
  it('takes as much as fits up to a break', () => {
    expect(paginate(250, 100, [40, 90, 130, 180, 240], [])).toEqual([[0, 90], [90, 180], [180, 250]])
    expect(paginate(100.4, 100, [], [])).toEqual([[0, 100.4]])
    // A break right at the edge counts, one at the start of the page does not.
    expect(paginate(200, 100, [100, 100.5], [])).toEqual([[0, 100], [100, 200]])
  })
  it('cuts what has no break between lines', () => {
    expect(paginate(150, 100, [], [[80, 95], [95, 110], [110, 125]])).toEqual([[0, 95], [95, 150]])
    // Something taller than a page has to be cut through.
    expect(paginate(150, 100, [], [[0, 150]])).toEqual([[0, 100], [100, 150]])
  })
})

describe('the address of a document that is drawn', () => {
  const base = 'https://x.test/preview/t/'
  it('goes in front of everything that loads something, behind the doctype', () => {
    const tag = `<base href="${base}">`
    expect(withBase('<!-- <head> --><!DOCTYPE html>\n<html lang="en">\n<head data-x="1"><link href="a.css"></head>', base)).toBe(`<!-- <head> --><!DOCTYPE html>\n<html lang="en">\n<head data-x="1">${tag}<link href="a.css"></head>`)
    expect(withBase('<!doctype html>\n<style></style><h1>x</h1>', base)).toBe(`<!doctype html>\n${tag}<style></style><h1>x</h1>`)
    expect(withBase('<header>x</header>', base)).toBe(`${tag}<header>x</header>`)
    expect(withBase('', base)).toBe(tag)
  })
  it('leaves an address of its own alone', () => {
    const own = '<head><base target="_top" href="https://y.test/"></head>'
    expect(withBase(own, base)).toBe(own)
  })
})

it('keeps pictures within what a browser can hold', () => {
  expect(scaleFor(100, 100, 2)).toBe(2)
  expect(scaleFor(100, 100, NaN)).toBe(1)
  expect(scaleFor(20_000, 10, 2)).toBe(0.8)
  const k = scaleFor(12_000, 12_000, 2)
  expect((12_000 * k) ** 2).toBeCloseTo(120_000_000, 0)
})

it('brings only the fonts and weights that a drawing uses', () => {
  const face = (from: number, to = from, italic = false) => ({ file: `${from}${italic ? 'i' : ''}.ttf`, from, to, italic })
  const added = [{ family: 'Inter', source: 'google' as const, faces: [face(400), face(400, 400, true), face(700)] }, { family: 'Other', source: 'file' as const, faces: [face(400)] }]
  const svg = (weight: number) => `<text font-family="&#39;Inter&#39;, Arial" font-weight="${weight}">Other</text>`
  expect(facesIn(svg(400), added).map((f) => f.face.file)).toEqual(['400.ttf'])
  expect(facesIn(svg(700), added).map((f) => f.face.file)).toEqual(['400.ttf', '700.ttf'])
  expect(facesIn('<text>Inter</text>', added)).toEqual([])
})
