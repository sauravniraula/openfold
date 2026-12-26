import { attach, blobOf, detach, type BoardJson } from '../../../shared/collab'
import { lit, type BoardColor } from './colors'
import { alike } from './links'
import { parseBoard, readContent, serializeBoard, type El, type Group, type Page, type PageContent } from './model'
import { contentOf, settledPage, sharing, type Snap } from './remote'
import { sound } from './values'

/**
 * A board as the store has it, and as the shared document has it: the content of the file, with references instead of large
 * pictures. Only what changed is looked at again, because this runs many times a second while someone drags something.
 */

type Raw = Record<string, unknown>
type Row = Raw & { id: string }
type Put = Parameters<typeof detach>[1]
type Get = Parameters<typeof attach>[1]

const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null
const special = (v: string) => v.startsWith('data:') || v.startsWith('blob:')

/** Replaces pictures anywhere in a value by what is known for them, and notes what is not. A value without any stays the same object. */
function swapped<T>(v: T, known: Map<string, string>, missing: Set<string>): T {
  if (typeof v === 'string') {
    if (!special(v)) return v
    const to = known.get(v)
    if (to === undefined) missing.add(v)
    return (to ?? v) as T
  }
  if (!isObj(v)) return v
  let copy: Raw | undefined
  for (const k in v) {
    const x = (v as Raw)[k]
    if (typeof x !== 'string' && !isObj(x)) continue
    const next = swapped(x, known, missing)
    if (next !== x) (copy ??= (Array.isArray(v) ? [...v] : { ...(v as Raw) }) as Raw)[k] = next
  }
  return (copy ?? v) as T
}

export function createWire() {
  /** Pictures of the board by what stands for them in the document, and the other way round. */
  const refs = new Map<string, string>(), pictures = new Map<string, string>()
  const rows = new WeakMap<object, Row>(), lists = new WeakMap<object, Row[]>()
  /** What was read last. Rows that nobody changed are the same objects the next time. */
  let last: { board: BoardJson; byRow: Map<Row, El>; byId: Map<string, Row>; snap: Snap } | null = null

  const plain = <T extends object>(list: T[]): Row[] => {
    let all = lists.get(list)
    if (!all) lists.set(list, (all = JSON.parse(JSON.stringify(list)) as Row[]))
    return all
  }

  /** The board for the document, or which pictures have to be stored first. */
  function write(s: Snap): { board: BoardJson } | { missing: string[] } {
    const pages = s.pages.map((p) => ({ ...p, ...contentOf(s, p.id)! })), missing = new Set<string>()
    const els = pages.flatMap((p) => p.elements.filter((e) => !rows.has(e))), groups = pages.flatMap((p) => p.groups.filter((g) => !rows.has(g))), ready = els.map((e) => swapped(e, refs, missing))
    if (missing.size) return { missing: [...missing] }
    if (els.length || groups.length) {
      // Exactly as in a file, so that opening one and joining a room show the same.
      const file = JSON.parse(serializeBoard(ready, '', groups)) as { elements: Row[]; groups?: Row[] }
      els.forEach((e, i) => rows.set(e, file.elements[i]))
      groups.forEach((g, i) => rows.set(g, file.groups![i]))
    }
    const list = (all: object[]): Row[] => { let l = lists.get(all); if (!l) lists.set(all, (l = all.map((x) => rows.get(x)!))); return l }
    const { colors, sizes, fonts } = s, empty = pages.map((p) => ({ ...p, elements: [], groups: [] }))
    const file = JSON.parse(serializeBoard([], pages[0].background, [], [], { pages: empty })) as Raw & { pages?: Raw[] }, { elements: _none, pages: rest, page, ...head } = file
    const content = (c: PageContent) => ({ ...(c.groups.length ? { groups: list(c.groups) } : {}), elements: list(c.elements) })
    return { board: {
      ...head, ...(colors.length ? { colors: plain(colors) } : {}), ...(sizes.length ? { sizes: plain(sizes) } : {}), ...(fonts.length ? { fonts: plain(fonts) } : {}), ...(page ? { page } : {}), ...content(pages[0]),
      ...(rest ? { pages: rest.map(({ elements: _e, ...p }, i) => ({ ...p, ...content(pages[i + 1]) })) } : {})
    } }
  }

  /** Whether only elements look different, and none came, went or changed places. */
  function onlyLooks(was: BoardJson, now: BoardJson): boolean {
    const p = [was, ...((was.pages as Raw[] | undefined) ?? [])], q = [now, ...((now.pages as Raw[] | undefined) ?? [])]
    const { elements: _a, pages: _b, ...x } = was, { elements: _c, pages: _d, ...y } = now
    return p.length === q.length && alike(x, y) && p.every((a, i) => {
      const b = q[i], e = a.elements as Row[], f = b.elements as Row[]
      if (e.length !== f.length || e.some((r, n) => r.id !== f[n].id)) return false
      if (!i) return true
      const { elements: _e, ...m } = a, { elements: _f, ...n } = b
      return alike(m, n)
    })
  }
  /** Reads some elements, with those that they are linked to. */
  function readSome(changed: Row[], byId: Map<string, Row>, s: Snap): Map<string, El> {
    const some = new Set(changed)
    for (const r of changed) for (const id of [r.frameId, r.source, (r.aBind as Raw | undefined)?.id, (r.bBind as Raw | undefined)?.id]) { const to = byId.get(id as string); if (to) some.add(to) }
    return new Map(lit(sound(readContent([...some], []).elements, s), s.colors).map((e) => [e.id, e]))
  }

  /** What can be read of a board. One damaged element, which only a broken app would send, does not cost the others. */
  function parsed(board: BoardJson) {
    try { return parseBoard(JSON.stringify(board)) } catch {
      const sound = (p: Raw) => ({ ...p, elements: (p.elements as Row[]).filter((r) => { try { return readContent([r], []).elements.length > 0 } catch { return false } }) })
      return parseBoard(JSON.stringify({ ...sound(board), ...(board.pages ? { pages: (board.pages as Raw[]).map(sound) } : {}) }))
    }
  }

  /**
   * The state of the document. `like` is one that has mostly the same in it, whose objects are used again. Elements whose
   * pictures are in `missing` look as they did before, or are left out while they are new.
   */
  function read(from: BoardJson, like: Snap): { snap: Snap; missing: string[] } {
    const missing = new Set<string>(), byId = new Map<string, Row>()
    const waiting = (list: Row[]) => {
      let all = true
      const next = list.flatMap((r) => {
        const lacks = new Set<string>()
        if (!last?.byRow.has(r)) swapped(r, pictures, lacks)
        if (!lacks.size) { byId.set(r.id, r); return [r] }
        for (const m of lacks) missing.add(m)
        all = false
        const old = last?.byId.get(r.id)
        if (old) byId.set(r.id, old)
        return old ? [old] : []
      })
      return all ? list : next
    }
    const board: BoardJson = { ...from, elements: waiting(from.elements as Row[]), ...(from.pages ? { pages: (from.pages as Raw[]).map((p) => ({ ...p, elements: waiting(p.elements as Row[]) })) } : {}) }
    const boards = [board, ...((board.pages as Raw[] | undefined) ?? [])], none = new Set<string>()
    let snap: Snap
    if (last && onlyLooks(last.board, board)) {
      const { byRow, snap: was } = last, changed = boards.flatMap((p) => (p.elements as Row[]).filter((r) => !byRow.has(r)))
      const read = changed.length ? readSome(changed, byId, was) : new Map<string, El>(), old = new Map(was.pages.flatMap((p) => contentOf(was, p.id)!.elements.map((e) => [e.id, e] as const)))
      const all = Object.fromEntries(was.pages.map((p, i): [string, PageContent] => {
        const c = contentOf(was, p.id)!
        if ((boards[i].elements as Row[]).every((r) => byRow.has(r))) return [p.id, { elements: c.elements, groups: c.groups, background: c.background }]
        const elements = (boards[i].elements as Row[]).flatMap((r) => { const e = byRow.has(r) ? old.get(r.id) : read.get(r.id); return e ? [byRow.has(r) ? e : swapped(e, pictures, none)] : [] })
        return [p.id, { ...settledPage(lit(elements, was.colors), c.groups, was.colors), background: c.background }]
      })), { [was.page]: open, ...others } = all
      snap = { ...was, ...open, others }
    } else {
      // Pictures come in afterwards: they are large, and nothing about them is checked.
      const { pages, colors, sizes, fonts } = parsed(board), [first, ...rest] = pages.map((p): Page & PageContent => ({ ...p, elements: p.elements.map((e) => swapped(e, pictures, none)) }))
      const content = ({ elements, groups, background }: PageContent): PageContent => ({ elements, groups, background })
      snap = { ...content(first), colors, sizes, fonts, pages: pages.map(({ id, name }) => ({ id, name })), page: first.id, others: Object.fromEntries(rest.map((p) => [p.id, content(p)])) }
    }
    snap = sharing(snap, like)
    const byRow = new Map<Row, El>()
    for (const p of snap.pages) for (const e of contentOf(snap, p.id)!.elements) { const r = byId.get(e.id); if (r) { byRow.set(r, e); rows.set(e, r) } }
    last = { board, byRow, byId, snap }
    return { snap, missing: [...missing] }
  }

  return {
    write, read,
    /** Stores pictures, so that `write` can refer to them. */
    async store(missing: string[], put: Put) {
      const { list } = (await detach({ list: missing }, put)) as { list: string[] }
      missing.forEach((s, i) => { refs.set(s, list[i]); pictures.set(list[i], s) })
    },
    /** Gets pictures, so that `read` can show them. One that cannot be found stays a reference, which shows as a missing picture. */
    async load(missing: string[], get: Get) {
      const { list } = (await attach({ list: missing }, get)) as { list: string[] }
      missing.forEach((r, i) => { pictures.set(r, list[i]); if (list[i] !== r || !blobOf(r)) refs.set(list[i], r); else refs.set(r, r) })
    }
  }
}
export type Wire = ReturnType<typeof createWire>
export type { BoardColor, Group }
