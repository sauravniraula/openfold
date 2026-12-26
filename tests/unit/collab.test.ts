import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { attach, blobOf, blobsIn, boardFrom, detach, fileOfDoc, fillDoc, keysBetween, readBoard, readText, writeBoard, writeText, type BoardJson } from '../../src/shared/collab'
import { parseBoard, serializeBoard, type El, type Group } from '../../src/renderer/src/canvas/model'

type Page = { id: string; name: string; background: string; elements: El[]; groups?: Group[] }
type Json = BoardJson & { elements: El[]; groups?: Group[]; pages?: Page[]; page?: { id: string; name: string } }
const box = (id: string, more: object = {}): El => ({ id, type: 'shape', shape: 'rect', x: 1.5, y: -2, w: 100, h: 50, rotation: 0, opacity: 1, fill: '#ffffff', stroke: '#1f2430', strokeWidth: 2, dash: 'solid', radius: 0, text: '', fontSize: 16, color: '#1f2430', align: 'center', ...more }) as El
const boxes = (n: number, from = 0) => Array.from({ length: n }, (_, i) => box(`e${from + i}`))
const file = (elements: El[], groups: Group[] = []) => serializeBoard(elements, '#ffffff', groups)
const copy = (doc: Y.Doc) => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(doc)); return d }
const docOf = (content: string, kind: 'canvas' | 'markdown' = 'canvas') => { const d = new Y.Doc(); fillDoc(d, kind, content); return d }
/** Everyone gets what the others have. */
const meet = (...docs: Y.Doc[]) => { for (const a of docs) for (const b of docs) if (a !== b) Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))) }
const read = (d: Y.Doc) => readBoard(d) as Json
const ids = (d: Y.Doc) => read(d).elements.map((e) => e.id)
const edit = (d: Y.Doc, fn: (b: Json) => object) => { const was = read(d); writeBoard(d, { ...was, ...fn(was) }, null, was) }
const updates = (d: Y.Doc) => { const all: Uint8Array[] = []; d.on('update', (u: Uint8Array) => all.push(u)); return all }

/** The same numbers in every run. */
function numbers(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return { chance: (p: number) => next() < p, below: (n: number) => Math.floor(next() * n) }
}

describe('text', () => {
  it('keeps the line endings of the file and shows \\n', () => {
    for (const text of ['', 'a\nb\n', 'a\r\nb\r\n', 'a\rb', '\ufeff# Hi\n', '😀\r\n'])
      expect(fileOfDoc(docOf(text, 'markdown'), 'markdown')).toBe(text)
    const d = docOf('a\r\nb', 'markdown')
    expect(readText(d)).toBe('a\nb')
    writeText(d, 'a\nx\nb')
    expect(fileOfDoc(d, 'markdown')).toBe('a\r\nx\r\nb')
    fillDoc(d, 'markdown', 'a\nb')
    expect(fileOfDoc(d, 'markdown')).toBe('a\nb')
  })

  it('writes the smallest edit', () => {
    const d = docOf('one two three', 'markdown'), all = updates(d), deltas: unknown[] = []
    d.getText('text').observe((e) => deltas.push(e.delta))
    writeText(d, 'one 2 three')
    writeText(d, 'one 2 three')
    expect(deltas).toEqual([[{ retain: 4 }, { delete: 3 }, { insert: '2' }]])
    expect(all).toHaveLength(1)
    writeText(d, 'aaa')
    writeText(d, 'aaaa')
    writeText(d, 'aa')
    expect(readText(d)).toBe('aa')
  })

  it('never cuts a character in half', () => {
    // These share the first half, and the last two the second half.
    for (const [a, b] of [['x😀y', 'x😁y'], ['😀', '😀😀'], ['😀😀', '😀'], ['a😀', 'a\ud83d\ude00\ud83d\ude01'], ['\ud83d\ude00', '\ud83c\ude00'], ['x\ud83d\ude00\ud83d\ude00', 'x\ud83c\ude00\ud83d\ude00']]) {
      const d = docOf(a, 'markdown'), other = copy(d)
      writeText(d, b)
      meet(d, other)
      expect(readText(d)).toBe(b)
      expect(readText(other)).toBe(b)
    }
  })

  it('merges what two people write, whatever it is', () => {
    const r = numbers(1), letters = ['a', 'b', '\n', '😀', '😁', 'é']
    for (let n = 0; n < 200; n++) {
      const a = docOf('start 😀 end\n', 'markdown'), b = copy(a)
      for (let i = 0; i < 6; i++) for (const d of [a, b]) {
        const chars = [...readText(d)], at = r.below(chars.length + 1)
        chars.splice(at, r.below(4), ...Array.from({ length: r.below(4) }, () => letters[r.below(letters.length)]))
        writeText(d, chars.join(''))
        expect(readText(d)).toBe(chars.join(''))
      }
      meet(a, b)
      expect(readText(a)).toBe(readText(b))
      expect(readText(a)).not.toContain('\ufffd')
    }
  })
})

describe('order keys', () => {
  it('are in order and between', () => {
    const r = numbers(2)
    let all = keysBetween(null, null, 3)
    for (let i = 0; i < 600; i++) {
      const at = r.below(all.length + 1), made = keysBetween(all[at - 1] ?? null, all[at] ?? null, 1 + r.below(3))
      all = [...all.slice(0, at), ...made, ...all.slice(at)]
    }
    for (let i = 1; i < all.length; i++) expect(all[i - 1] < all[i]).toBe(true)
    expect(all.every((k) => /^[0-9a-z]*[1-9a-z]$/.test(k))).toBe(true)
  })
  it('stay short at the ends of a list', () => {
    let top = keysBetween(null, null, 1)[0], bottom = top
    for (let i = 0; i < 20_000; i++) { top = keysBetween(top, null, 1)[0]; bottom = keysBetween(null, bottom, 1)[0] }
    expect(top.length).toBeLessThanOrEqual(8)
    expect(bottom.length).toBeLessThanOrEqual(8)
  })
})

describe('board files', () => {
  const g = (id: string, more: object = {}): Group => ({ id, name: id, ...more })
  const full = serializeBoard([box('a'), box('b', { groupId: 'g1' }), box('c', { groupId: 'g2' })], '#ffffff', [g('g1'), g('g2', { parentId: 'g1' })], [{ id: 'c1', name: 'Red', light: '#f00' }], {
    sizes: [{ id: 's1', name: 'Gap', value: 8 }], fonts: [{ id: 'f1', name: 'Body', font: 'Inter' }],
    pages: [{ id: 'one', name: 'One', elements: [], groups: [], background: '' }, { id: 'two', name: 'Two', background: '#000000', elements: [box('d', { groupId: 'g3' })], groups: [g('g3')] }, { id: 'three', name: 'Three', background: '#111111', elements: [], groups: [] }]
  })

  it('come back to the byte', () => {
    const odd = JSON.parse(full)
    Object.assign(odd, { later: { a: [1, null, -0.1, 1e21] } })
    odd.pages[0].extra = 'x'
    odd.page.extra = 1
    odd.elements[0].unknown = { deep: ['😀', true] }
    for (const text of [full, file([]), file(boxes(30)), serializeBoard([box('a')], '#ffffff', [], [], { pages: [{ id: 'p', name: 'Mine', elements: [], groups: [], background: '' }] })]) {
      expect(fileOfDoc(docOf(text), 'canvas')).toBe(text)
      expect(fileOfDoc(copy(docOf(text)), 'canvas')).toBe(text)
    }
    const { type, version, ...rest } = odd, moved = { future: 1, version, type, groups: rest.groups, ...rest }
    for (const x of [odd, moved, { type, version: 1, elements: [] }, { type, version: 1, elements: [], groups: [], colors: [] }]) {
      const d = copy(docOf(JSON.stringify(x)))
      expect(JSON.stringify(readBoard(d))).toBe(JSON.stringify(x))
    }
  })

  it('that are empty are an empty board', () => {
    expect(readBoard(docOf(''))).toEqual({ type: 'canvas-board', version: 1, background: '#f6f7f9', elements: [] })
    const d = new Y.Doc()
    expect(readBoard(d)).toEqual(readBoard(docOf('')))
    edit(d, () => ({ elements: [box('a')], version: 2, page: { id: 'page-1', name: 'Page 1' }, pages: [{ id: 'p2', name: 'Two', background: '#fff', elements: [] }] }))
    expect(read(d).pages).toHaveLength(1)
    expect(ids(d)).toEqual(['a'])
    expect(read(d).background).toBe('#f6f7f9')
  })

  it('of another kind are refused', () => {
    for (const bad of ['hello', '{}', '[]', '{"type":"canvas-board","version":1}', '{"type":"canvas-board","version":3,"elements":[]}', '{"type":"canvas-board","version":1,"elements":[{"id":"a"}]}', '{"type":"canvas-board","version":2,"elements":[],"pages":[{}]}'])
      expect(() => fillDoc(new Y.Doc(), 'canvas', bad)).toThrow()
  })

  it('with ids that cannot stay get the same new ones everywhere', () => {
    const line = { id: 'L', type: 'line', x: 0, y: 0, w: 1, h: 1, rotation: 0, a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, aBind: { id: 'Box 1', nx: 0, ny: 0 } }
    const text = JSON.stringify({ type: 'canvas-board', version: 1, elements: [box('Box 1', { groupId: 'dup' }), box('dup'), box('dup'), line, box('x', { groupId: 'none' })], groups: [{ id: 'dup', name: 'G' }] })
    const b = read(docOf(text))
    expect(b.elements.map((e) => e.id)).toEqual(['box-1', 'dup', 'dup-2', 'l', 'x'])
    expect(b.elements[3]).toMatchObject({ aBind: { id: 'box-1' } })
    expect(b.groups).toEqual([{ id: 'dup-3', name: 'G' }, { id: 'none', name: 'Group' }])
    expect(b.elements[0].groupId).toBe('dup-3')
    expect(parseBoard(fileOfDoc(docOf(text), 'canvas')).elements.map((e) => e.id)).toEqual(b.elements.map((e) => e.id))
  })

  it('are the same updates each time they are read', () => {
    const state = () => { const d = new Y.Doc(); d.clientID = 7; fillDoc(d, 'canvas', full); return Y.encodeStateAsUpdate(d) }
    expect(state()).toEqual(state())
  })
})

describe('board edits', () => {
  it('write only what changed', () => {
    const d = docOf(file(boxes(1000))), all = updates(d)
    edit(d, (b) => ({ elements: b.elements.map((e, i) => (i === 500 ? { ...e, x: 9 } : e)) }))
    edit(d, (b) => ({ elements: [...b.elements.slice(1), b.elements[0]] }))
    edit(d, (b) => ({ elements: [...b.elements.slice(0, 10), box('new'), ...b.elements.slice(10)] }))
    edit(d, (b) => ({ elements: b.elements.filter((e) => e.id !== 'e3') }))
    edit(d, () => ({ background: '#123456' }))
    edit(d, (b) => ({ elements: [...b.elements] }))
    expect(all).toHaveLength(5)
    for (const u of all) expect(u.length).toBeLessThan(400)
  })

  it('leave out fields that are undefined', () => {
    const d = docOf(file([box('a')]))
    edit(d, () => ({ elements: [box('a', { name: undefined, x: 3 })] }))
    expect(Object.keys(read(d).elements[0])).not.toContain('name')
  })

  it('are quick on a large board', () => {
    const d = docOf(file(boxes(5000)))
    const time = (fn: (b: Json) => object) => { const was = read(d), next = { ...was, ...fn(was) }, t = performance.now(); writeBoard(d, next, null, was); return performance.now() - t }
    const change = () => Math.min(...Array.from({ length: 10 }, (_, n) => time((b) => ({ elements: b.elements.map((e, i) => (i === 2500 ? { ...e, x: n } : e)) }))))
    expect(change()).toBeLessThan(15)
    expect(time((b) => ({ elements: [...b.elements.slice(100), ...b.elements.slice(0, 100)] }))).toBeLessThan(100)
  })

  it('by several people all stay', () => {
    const a = docOf(file(boxes(6))), b = copy(a), c = copy(a)
    edit(a, (x) => ({ elements: x.elements.map((e) => (e.id === 'e1' ? { ...e, x: 50 } : e)) }))
    edit(b, (x) => ({ elements: [...x.elements.filter((e) => e.id !== 'e0'), box('n')] }))
    edit(c, (x) => ({ elements: [x.elements[5], ...x.elements.slice(0, 5)], colors: [{ id: 'c', name: 'C', light: '#fff' }] }))
    meet(a, b, c)
    expect(ids(a)).toEqual(['e5', 'e1', 'e2', 'e3', 'e4', 'n'])
    expect(read(a).elements[1].x).toBe(50)
    expect(read(a).colors).toHaveLength(1)
    expect(fileOfDoc(a, 'canvas')).toBe(fileOfDoc(b, 'canvas'))
    expect(fileOfDoc(a, 'canvas')).toBe(fileOfDoc(c, 'canvas'))
  })

  it('made from an older board leave what others did since', () => {
    const d = docOf(file(boxes(5))), was = read(d)
    edit(d, (b) => ({ elements: [b.elements[4], ...b.elements.slice(1, 4).map((e) => (e.id === 'e2' ? { ...e, x: 77 } : e)), box('other')], background: '#000000' }))
    writeBoard(d, { ...was, elements: [...was.elements.map((e) => (e.id === 'e3' ? { ...e, y: 88 } : e)), box('mine')] }, null, was)
    const now = read(d)
    expect(ids(d).slice(0, 4)).toEqual(['e4', 'e1', 'e2', 'e3'])
    expect(ids(d)).toEqual(expect.arrayContaining(['mine', 'other']))
    expect(ids(d)).not.toContain('e0')
    expect(now.elements[2].x).toBe(77)
    expect(now.elements[3].y).toBe(88)
    expect(now.background).toBe('#000000')
  })

  it('of one element: an edit brings back what someone else removed, and of two edits one stays', () => {
    const a = docOf(file(boxes(3))), b = copy(a)
    edit(a, (x) => ({ elements: x.elements.filter((e) => e.id !== 'e1') }))
    edit(b, (x) => ({ elements: x.elements.map((e) => (e.id === 'e1' ? { ...e, x: 5 } : e)) }))
    meet(a, b)
    expect(ids(a)).toEqual(['e0', 'e1', 'e2'])
    edit(a, (x) => ({ elements: x.elements.map((e) => (e.id === 'e1' ? { ...e, x: 6, y: 6 } : e)) }))
    edit(b, (x) => ({ elements: x.elements.map((e) => (e.id === 'e1' ? { ...e, x: 7, y: 7 } : e)) }))
    meet(a, b)
    expect(read(a).elements[1].x).toBe(read(a).elements[1].y)
    expect(read(a)).toEqual(read(b))
  })

  it('insert between two that came to the same place at once', () => {
    const a = docOf(file(boxes(2))), b = copy(a)
    edit(a, (x) => ({ elements: [...x.elements, box('a')] }))
    edit(b, (x) => ({ elements: [...x.elements, box('b')] }))
    meet(a, b)
    expect(ids(a)).toEqual(['e0', 'e1', 'a', 'b'])
    edit(a, (x) => ({ elements: [...x.elements.slice(0, 3), box('m'), x.elements[3]] }))
    expect(ids(a)).toEqual(['e0', 'e1', 'a', 'm', 'b'])
  })

  it('in one place a thousand times keep keys short', () => {
    const d = docOf(file(boxes(2)))
    for (let i = 0; i < 1000; i++) edit(d, (b) => ({ elements: [...b.elements.slice(0, -1), box(`n${i}`), b.elements.at(-1)!] }))
    expect(ids(d)).toEqual(['e0', ...Array.from({ length: 1000 }, (_, i) => `n${i}`), 'e1'])
    d.getMap('elements').forEach((v) => expect((v as [string])[0].length).toBeLessThanOrEqual(64))
  })

  it('keep elements whose folder or page is gone', () => {
    const start = serializeBoard([box('a'), box('b', { groupId: 'g' })], '#ffffff', [{ id: 'g', name: 'G' }], [], { pages: [{ id: 'one', name: 'One', elements: [], groups: [], background: '' }, { id: 'two', name: 'Two', background: '#ffffff', elements: [box('c')], groups: [] }] })
    const a = docOf(start), b = copy(a)
    edit(a, (x) => ({ version: 1, pages: undefined, groups: undefined, elements: x.elements.map((e) => ({ ...e, groupId: undefined })) }))
    edit(b, (x) => ({ elements: [...x.elements, box('d', { groupId: 'g' })], pages: x.pages!.map(({ elements, ...p }) => ({ ...p, groups: [{ id: 'h', name: 'H' }], elements: [...elements, box('e', { groupId: 'h' })] })) }))
    meet(a, b)
    const now = read(a)
    expect(now).toEqual(read(b))
    expect(now.pages).toBeUndefined()
    expect(now.elements.map((e) => [e.id, e.groupId])).toEqual([['a', undefined], ['b', undefined], ['d', undefined], ['e', 'h']])
  })

  it('that put two folders into each other leave no circle', () => {
    const a = docOf(file([box('a', { groupId: 'g' }), box('b', { groupId: 'h' })], [{ id: 'g', name: 'G' }, { id: 'h', name: 'H' }])), b = copy(a)
    edit(a, (x) => ({ groups: x.groups!.map((g) => (g.id === 'g' ? { ...g, parentId: 'h' } : g)) }))
    edit(b, (x) => ({ groups: x.groups!.map((g) => (g.id === 'h' ? { ...g, parentId: 'g' } : g)) }))
    meet(a, b)
    expect(read(a)).toEqual(read(b))
    expect(read(a).groups!.filter((g) => g.parentId)).toHaveLength(1)
  })

  it('that remove a page each still leave one', () => {
    const a = docOf(serializeBoard([box('a')], '#ffffff', [], [], { pages: [{ id: 'one', name: 'One', elements: [], groups: [], background: '' }, { id: 'two', name: 'Two', background: '#000000', elements: [box('b')], groups: [] }] })), b = copy(a)
    edit(a, (x) => ({ version: 1, background: '#000000', page: { id: 'two', name: 'Two' }, elements: x.pages![0].elements, pages: undefined }))
    edit(b, () => ({ version: 1, pages: undefined }))
    meet(a, b)
    expect(read(a)).toEqual({ type: 'canvas-board', version: 1, background: '#f6f7f9', elements: [] })
    edit(a, () => ({ elements: [box('c')] }))
    expect(ids(a)).toEqual(['c'])
  })

  it('from someone who sends anything do not break the board', () => {
    const d = docOf(file(boxes(2))), other = copy(d)
    other.transact(() => {
      const els = other.getMap('elements')
      ;[5, null, [], ['a'], ['a', { id: 'other' }, 'page-1'], ['a', { id: 'q5', x: 'no' }, 'page-1']].forEach((v, i) => els.set(`q${i}`, v))
      els.set('q9', [{}, box('q9'), 5])
      other.getMap('pages').set('zz', 'zz')
      other.getMap('fields').set('nothing', 1)
      other.getMap('fields').set('/', 5)
    })
    meet(d, other)
    expect(ids(d)).toEqual(['e0', 'e1', 'q9'])
    parseBoard(fileOfDoc(d, 'canvas'))
  })
})

it('any mixture of edits by three people ends the same for all and can be opened', () => {
  for (let seed = 0; seed < 150; seed++) {
    const r = numbers(seed), pick = <T>(l: T[]) => l[r.below(l.length)]
    let made = 0
    const first = docOf(serializeBoard(boxes(8).map((e, i) => (i > 1 && i < 5 ? { ...e, groupId: 'g' } : e)), '#ffffff', [{ id: 'g', name: 'G' }], [], { pages: [{ id: 'one', name: 'One', elements: [], groups: [], background: '' }, { id: 'two', name: 'Two', background: '#000000', elements: boxes(3, 20), groups: [] }] }))
    const docs = [first, copy(first), copy(first)]
    /** One random edit by a person, as the app would leave the board after it. */
    const step = (d: Y.Doc, who: number) => {
      const was = read(d), pages: Page[] = structuredClone([{ ...(was.page ?? { id: 'page-1', name: 'Page 1' }), background: was.background as string, elements: was.elements, groups: was.groups }, ...(was.pages ?? [])])
      const p = pick(pages), id = `n${who}-${made++}`, els = p.elements, at = r.below(els.length + 1)
      switch (r.below(9)) {
        case 0: els.splice(at, 0, box(id)); break
        case 1: els.splice(at, 1 + r.below(2)); break
        case 2: { const from = r.below(els.length + 1), some = els.splice(from, 1 + r.below(3)); els.splice(at, 0, ...some); break }
        case 3: if (els[at]) els[at] = { ...els[at], x: r.below(1000) }; break
        case 4: { p.groups = [...(p.groups ?? []), { id, name: id, ...(p.groups?.length && r.chance(0.5) ? { parentId: pick(p.groups).id } : {}) }]; for (let i = at; i < Math.min(els.length, at + 3); i++) els[i] = { ...els[i], groupId: id }; break }
        case 5: if (p.groups?.length) { const g = pick(p.groups).id; p.groups = p.groups.filter((x) => x.id !== g).map((x) => (x.parentId === g ? { ...x, parentId: undefined } : x)); p.elements = els.map((e) => (e.groupId === g ? { ...e, groupId: undefined } : e)) } break
        case 6: if (pages.length > 1 && r.chance(0.5)) pages.splice(pages.indexOf(p), 1); else pages.splice(r.below(pages.length + 1), 0, { id, name: id, background: '#222222', elements: [box(`${id}x`)] }); break
        case 7: { const to = pick(pages), some = els.splice(at, 2).map((e) => ({ ...e, groupId: undefined })); to.elements.push(...some); break }
        case 8: if (p.groups && p.groups.length > 1) { const [a, b] = [pick(p.groups), pick(p.groups)]; if (a !== b && !b.parentId) a.parentId = b.id; break } p.background = `#00000${r.below(9)}`
      }
      // `tidyGroups` and the rest of the app leave a sound board.
      const { pages: [one, ...rest], colors } = parseBoard(JSON.stringify({ type: 'canvas-board', version: 2, background: pages[0].background, page: { id: pages[0].id, name: pages[0].name }, elements: pages[0].elements, groups: pages[0].groups, pages: pages.slice(1) }))
      const next = JSON.parse(serializeBoard(one.elements, one.background, one.groups, colors, { pages: [one, ...rest] })) as Json
      if (r.chance(0.7)) writeBoard(d, next, null, was); else writeBoard(d, next)
      expect(read(d)).toEqual(next)
    }
    for (let round = 0; round < 6; round++) {
      docs.forEach((d, who) => { for (let i = r.below(4); i >= 0; i--) step(d, who) })
      if (r.chance(0.5)) meet(docs[0], docs[1]); else meet(...docs)
    }
    meet(...docs)
    const text = fileOfDoc(docs[0], 'canvas')
    for (const d of docs) expect(fileOfDoc(d, 'canvas')).toBe(text)
    const a = parseBoard(text), json = JSON.parse(text) as Json
    // Nothing got a random id, was moved or lost.
    for (const [i, p] of [json, ...(json.pages ?? [])].entries()) {
      expect(a.pages[i].elements.map((e) => [e.id, e.groupId])).toEqual(p.elements.map((e) => [e.id, e.groupId]))
      const has = new Map((p.groups ?? []).map((g) => [g.id, g.parentId]))
      for (const g of a.pages[i].groups) expect([g.id, has.get(g.id)]).toEqual([g.id, g.parentId])
    }
    // A file of a merged doc is read as the same thing again.
    expect(readBoard(docOf(text))).toEqual(json)
  }
})

describe('pictures', () => {
  const large = (n = 20_000, fill = 7) => { const b = new Uint8Array(n).fill(fill); return { bytes: b, url: `data:image/png;base64,${Buffer.from(b).toString('base64')}` } }
  const store = () => { const m = new Map<string, Uint8Array>(); return { m, put: async (sha: string, b: Uint8Array) => { m.set(sha, b) }, get: async (sha: string) => m.get(sha) ?? null } }

  it('leave the board and come back', async () => {
    const s = store(), a = large(), b = large(30_001, 9), small = 'data:image/png;base64,AAAA'
    const board = { elements: [{ id: 'a', src: a.url }, { id: 'b', src: small }, { id: 'c', fills: [{ image: b.url }] }, { id: 'd', content: `see ${a.url}` }, { id: 'e', src: a.url }], pages: [{ elements: [{ id: 'f', src: b.url }] }] }
    const out = (await detach(board, s.put)) as typeof board
    expect([...s.m.values()]).toEqual([a.bytes, b.bytes])
    expect(blobOf(out.elements[0].src)).toEqual({ mime: 'image/png', sha: [...s.m.keys()][0] })
    expect(new Set(blobsIn(JSON.stringify(out)))).toEqual(new Set(s.m.keys()))
    expect(out.elements[1]).toBe(board.elements[1])
    expect(out.elements[3]).toBe(board.elements[3])
    expect(await attach(out, s.get)).toEqual(board)
    expect(await attach(out, async () => null)).toEqual(out)
  })

  it('that are not in the usual form stay as they are', async () => {
    const s = store(), { url } = large(), board = { a: `${url}!`, b: url.replace('image/png', 'image/png;x=1'), c: `${url.slice(0, 40)} ${url.slice(40)}`, d: `data:,${'x'.repeat(20_000)}` }
    expect(await detach(board, s.put)).toBe(board)
  })

  it('are never mistaken for what a person wrote', async () => {
    const s = store(), { url } = large(), ref = ((await detach({ url }, s.put)) as { url: string }).url
    const board = { text: ref, twice: `blob:${ref}`, other: 'blob:nothing', src: url }
    const out = await detach(board, s.put)
    expect(out.src).toBe(ref)
    expect(blobOf(out.text)).toBeNull()
    expect(await attach(out, s.get)).toEqual(board)
  })
})

it('reads what the app writes without changing it', () => {
  const text = file(boxes(3))
  expect(boardFrom(text)).toEqual(JSON.parse(text))
})
