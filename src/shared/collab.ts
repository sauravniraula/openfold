import * as Y from 'yjs'

/**
 * How a document looks while several people edit it at once. Used by the room (`cloud/src/room.ts`) and by the live client.
 *
 * Text (Markdown and HTML):
 *   Y.Text 'text'      the text, always with \n, so that offsets are those of the code editor
 *   Y.Map 'fields'     'eol': '\r\n' or '\r', when the file has these line endings
 *
 * Boards. Every map but `fields` has one entry for each thing, by its id: [order key, the thing as in the file, id of its page].
 *   Y.Map 'elements', 'groups'            order keys count within a page
 *   Y.Map 'colors', 'sizes', 'fonts'      the page is ''
 *   Y.Map 'pages'                         the page is ''. Without what is on it: `elements` and `groups` are null when they are at an
 *                                         unusual place among its fields, and absent otherwise. The first one has the `background` of the file
 *   Y.Map 'fields'                        fields of the file that this version does not know, and '' for the order of all when it is unusual
 *
 * An entry is replaced as a whole, so of two people who change one element at once the last one wins, and everything else merges.
 * What a merge can break, such as a folder that is gone, is mended while reading. That gives the same for everyone and writes nothing;
 * the next edit of anyone keeps it.
 *
 * For whoever uses it:
 * - What `readBoard` returns belongs to the doc and must not be changed. An element that nobody changed is the same object each time.
 * - Pass `was` to `writeBoard`: the board that `next` was made from. Unchanged lists and elements should be the same objects in both.
 * - Pictures are references in the doc. Store the bytes first, then write the reference.
 */

export type LiveKind = 'canvas' | 'markdown' | 'html'
export type BoardJson = Record<string, unknown>
/** Has to be raised when the same content gives other updates than before. Rooms count on `fillDoc` doing the same in an empty doc each time. */
export const FILL_VERSION = 1
type Raw = Record<string, unknown>
type Thing = Raw & { id: string }
interface Entry { key: string; value: Thing; page: string }

const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// ---- Text ----

/** With \n for every line ending. `fileOfDoc` has those of the file. */
export function readText(doc: Y.Doc): string { return doc.getText('text').toString() }

/** Replaces only what is between the first and the last difference. */
export function writeText(doc: Y.Doc, text: string, origin?: unknown): void {
  const was = readText(doc), next = text.replace(/\r\n?/g, '\n')
  if (was === next) return
  const most = Math.min(was.length, next.length)
  let from = 0, end = 0
  while (from < most && was[from] === next[from]) from++
  // Half a character is not a place to cut: Yjs would replace both halves.
  if (from && /[\ud800-\udbff]/.test(was[from - 1])) from--
  while (end < most - from && was[was.length - 1 - end] === next[next.length - 1 - end]) end++
  if (end && /[\udc00-\udfff]/.test(was[was.length - end])) end--
  doc.transact(() => {
    const t = doc.getText('text')
    if (was.length - end > from) t.delete(from, was.length - end - from)
    if (next.length - end > from) t.insert(from, next.slice(from, next.length - end))
  }, origin)
}

// ---- Order keys ----

/**
 * A key is a fraction in base 36 without zeros at the end, so there is always room between two of them, and comparing them as
 * strings is comparing the numbers. At either end of a list keys go on in steps and stay short.
 */
const WIDTH = 8, STEP = 36n ** 3n, LONGEST = 64
function toNumber(key: string, width: number): bigint {
  const s = key.padEnd(width, '0')
  let n = 0n
  for (let i = 0; i < s.length; i += 10) { const part = s.slice(i, i + 10); n = n * 36n ** BigInt(part.length) + BigInt(parseInt(part, 36)) }
  return n
}
/** So many keys above `a` and below `b`, in order. Null is the end of the list. `a` has to be less than `b`. */
export function keysBetween(a: string | null, b: string | null, count: number): string[] {
  const run = (from: bigint, step: bigint, width: number) => Array.from({ length: count }, (_, i) => (from + step * BigInt(i + 1)).toString(36).padStart(width, '0').replace(/0+$/, ''))
  const n = BigInt(count), top = 36n ** BigInt(WIDTH)
  if (a === null || b === null) {
    const from = a !== null ? toNumber(a.slice(0, WIDTH), WIDTH) : b !== null ? toNumber(b.slice(0, WIDTH), WIDTH) - STEP * (n + 1n) : top / 2n
    if (from >= 0n && from + STEP * n < top) return run(from, STEP, WIDTH)
  }
  for (let width = Math.max(WIDTH, a?.length ?? 0, b?.length ?? 0); ; width++) {
    const low = a === null ? 0n : toNumber(a, width), step = ((b === null ? 36n ** BigInt(width) : toNumber(b, width)) - low) / (n + 1n)
    if (step > 0n) return run(low, step, width)
  }
}

/** The places in a list of numbers that together are the longest rising sequence. */
function rising(list: number[]): Set<number> {
  const ends: number[] = [], before: number[] = []
  list.forEach((v, i) => {
    let lo = 0, hi = ends.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[ends[mid]] < v) lo = mid + 1; else hi = mid }
    before[i] = lo ? ends[lo - 1] : -1
    ends[lo] = i
  })
  const out = new Set<number>()
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) out.add(i)
  return out
}

// ---- Boards ----

const KINDS = ['pages', 'groups', 'elements', 'colors', 'sizes', 'fonts'] as const
type Kind = (typeof KINDS)[number]
/** What `serializeBoard` in model.ts writes, in its order. */
const FILE_KEYS = ['type', 'version', 'background', 'colors', 'sizes', 'fonts', 'page', 'groups', 'elements', 'pages'], PAGE_KEYS = ['id', 'name', 'background', 'groups', 'elements']
/** As in model.ts: the page of a board that never had more than one, the colour of an empty board, and the most that can be opened. */
const FIRST = 'page-1', BACKGROUND = '#f6f7f9', MAX_ELEMENTS = 50_000
const EMPTY: BoardJson = { type: 'canvas-board', version: 1, background: BACKGROUND, elements: [] }

const safeId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{1,64}$/.test(v)
/** `parseBoard` refuses a whole board for one element without these. */
const placed = (e: Raw) => isNum(e.x) && isNum(e.y) && isNum(e.w) && isNum(e.h) && isNum(e.rotation) && e.w >= 0 && e.h >= 0
const listOf = (v: unknown): Thing[] => (Array.isArray(v) ? v.filter((x): x is Thing => isObj(x) && typeof x.id === 'string' && !!x.id) : [])
const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v !== undefined)

/** The names of the fields, unless they are the usual ones in their usual order. */
function unusual(o: Raw, usual: string[]): string[] | undefined {
  const keys = Object.keys(o).filter((k) => o[k] !== undefined)
  return same(keys, usual.filter((k) => k === 'elements' || filled(o[k]))) ? undefined : keys
}
/** An object with its fields in the order they had, and those that came later where they usually are. */
function arranged(o: Raw, usual: string[], keys?: unknown): Raw {
  const has = (k: unknown): k is string => typeof k === 'string' && Object.hasOwn(o, k) && o[k] !== undefined
  const order = [...new Set((Array.isArray(keys) ? keys : []).filter(has))], known = new Set(order)
  for (const k of [...usual, ...Object.keys(o).filter((k) => !usual.includes(k)).sort()]) {
    if (known.has(k) || !has(k) || !(k === 'elements' || filled(o[k]))) continue
    const after = usual.includes(k) ? order.findIndex((x) => usual.indexOf(x) > usual.indexOf(k)) : -1
    order.splice(after < 0 ? order.length : after, 0, k)
  }
  return Object.fromEntries(order.map((k) => [k, o[k]]))
}

/** A board taken apart: single fields, and things by kind and page. */
interface Parts { fields: Map<string, unknown>; lists: Record<Kind, Map<string, Thing[]>> }

const withoutLists = ({ elements: _elements, groups: _groups, ...rest }: Raw): Raw => rest

function partsOf(board: BoardJson): Parts {
  const page = isObj(board.page) ? board.page : {}, id = safeId(page.id) ? page.id : FIRST, rest = listOf(board.pages), keys = unusual(board, FILE_KEYS)
  // The lists stay the same objects, which tells the quickest that nothing in them changed.
  const list = (v: unknown) => (Array.isArray(v) ? (v as Thing[]) : [])
  const content = (k: 'elements' | 'groups') => new Map([[id, list(board[k])], ...rest.map((p): [string, Thing[]] => [p.id, list(p[k])])])
  const named = (k: Kind) => new Map([['', list(board[k])]])
  return {
    fields: new Map([...Object.entries(board).filter(([k, v]) => k && v !== undefined && !FILE_KEYS.includes(k)), ...(keys ? [['', keys] as const] : []), ...(board.version === 2 && !rest.length ? [['version', 2] as const] : [])]),
    lists: {
      pages: new Map([['', [
        { ...withoutLists(page), id, ...(board.background === undefined ? {} : { background: board.background }) },
        ...rest.map((p): Thing => ({ ...(unusual(p, PAGE_KEYS) ? { ...p, elements: null, ...(p.groups === undefined ? {} : { groups: null }) } : withoutLists(p)), id: p.id }))
      ]]]),
      groups: content('groups'), elements: content('elements'), colors: named('colors'), sizes: named('sizes'), fonts: named('fonts')
    }
  }
}

/** Anyone who may edit can send anything, so what is not an entry is passed over. */
function entryOf(kind: Kind, id: string, v: unknown): Entry | null {
  if (!Array.isArray(v) || !isObj(v[1]) || v[1].id !== id || (kind === 'elements' && !placed(v[1]))) return null
  const [key, value, page] = v as [unknown, Thing, unknown]
  return { key: typeof key === 'string' && key.length <= LONGEST && /^[0-9a-z]*$/.test(key) ? key.replace(/0+$/, '') : '', value, page: typeof page === 'string' ? page : '' }
}
/** All entries of a kind from the bottom up. Two people can come to the same key; the id decides then. */
function entries(doc: Y.Doc, kind: Kind): Entry[] {
  const all: Entry[] = []
  doc.getMap(kind).forEach((v, id) => { const e = entryOf(kind, id, v); if (e) all.push(e) })
  return all.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.value.id < b.value.id ? -1 : 1))
}
function partsIn(doc: Y.Doc): Parts {
  const byPage = (kind: Kind) => {
    const out = new Map<string, Thing[]>()
    for (const { page, value } of entries(doc, kind)) { const list = out.get(page); if (list) list.push(value); else out.set(page, [value]) }
    return out
  }
  return { fields: new Map(doc.getMap('fields').entries()), lists: Object.fromEntries(KINDS.map((k) => [k, byPage(k)])) as Parts['lists'] }
}

/** As it would be in a file, without fields that are undefined. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** Writes how the things of one kind differ. */
function writeKind(doc: Y.Doc, kind: Kind, was: Map<string, Thing[]>, next: Map<string, Thing[]>): void {
  const map = doc.getMap(kind)
  const changed = [...new Set([...was.keys(), ...next.keys()])].filter((p) => was.get(p) !== next.get(p) && (was.get(p)?.length || next.get(p)?.length))
  const before = new Map<string, { value: Thing; page: string; at: number }>(), left = new Set<string>()
  for (const page of changed) {
    was.get(page)?.forEach((value, at) => before.set(value.id, { value, page, at }))
    next.get(page)?.forEach((value) => left.add(value.id))
  }
  for (const id of before.keys()) if (!left.has(id)) map.delete(id)

  for (const page of changed) {
    const a = was.get(page) ?? [], b = next.get(page) ?? []
    // Mostly the things are the same ones in the same order, and one or a few of them look different.
    if (a.length === b.length && a.every((v, i) => v.id === b[i].id)) {
      const edited = b.filter((v, i) => v !== a[i] && !same(v, a[i])), there = edited.map((v) => entryOf(kind, v.id, map.get(v.id)))
      if (there.every((e) => e?.key)) { edited.forEach((v, i) => map.set(v.id, [there[i]!.key, plain(v), there[i]!.page])); continue }
    }
    const items: { value: Thing; edited: boolean; at: number; key: string }[] = []
    for (const value of b) {
      const old = before.get(value.id), edited = !old || !same(old.value, value), stays = old?.page === page, now = entryOf(kind, value.id, map.get(value.id))
      // Someone else removed it or moved it to another page meanwhile. An edit brings it back, or goes along.
      if (stays && !now && !edited) continue
      if (stays && now && now.page !== page) { if (edited) map.set(value.id, [now.key, plain(value), now.page]); continue }
      items.push({ value, edited, at: old?.at ?? -1, key: stays && now?.page === page ? now.key : '' })
    }
    // As many as possible keep their key.
    const keep = items.filter((i) => i.key)
    if (keep.some((i, n) => n && i.at < keep[n - 1].at)) { const up = rising(keep.map((i) => i.at)); keep.forEach((i, n) => { if (!up.has(n)) i.key = '' }) }

    const keys = new Map<(typeof items)[number], string>()
    const rekey = (list: typeof items, a: string | null, b: string | null) => keysBetween(a, b, list.length).forEach((k, n) => keys.set(list[n], k))
    let run: typeof items = [], last: string | null = null, top: string | null = null
    for (const i of items) {
      // Nothing fits between two that have the same key, so the upper one gets another as well.
      if (!i.key || (run.length && i.key === last)) { run.push(i); continue }
      // When someone else changed the order meanwhile, the next one here can be beneath the last one there.
      if (run.length) rekey(run, last, last !== null && i.key < last ? (entries(doc, kind).find((e) => e.page === page && e.key > last!)?.key ?? null) : i.key)
      run = []
      last = i.key
      if (top === null || top < last) top = last
    }
    if (run.length) rekey(run, top, null)
    // Only after more than a hundred insertions in one and the same place.
    if ([...keys.values()].some((k) => k.length > LONGEST)) rekey(items, null, null)
    for (const i of items) if (i.edited || keys.has(i)) map.set(i.value.id, [keys.get(i) ?? i.key, plain(i.value), page])
  }
}

/** Writes what differs between `was` and `next`, in one transaction. Without `was`, the doc gets exactly the content of `next`. */
export function writeBoard(doc: Y.Doc, next: BoardJson, origin?: unknown, was?: BoardJson): void {
  if (next === was) return
  doc.transact(() => {
    // `was` is as it was read, so first that has to be what the doc has. An empty doc reads as a board with one page, too.
    if (was && (mended.has(doc) || !doc.getMap('pages').size)) writeBoard(doc, readBoard(doc))
    const from = was ? partsOf(was) : partsIn(doc), to = partsOf(next), fields = doc.getMap('fields')
    for (const k of from.fields.keys()) if (!to.fields.has(k)) fields.delete(k)
    for (const [k, v] of to.fields) if (!from.fields.has(k) || !same(from.fields.get(k), v)) fields.set(k, plain(v))
    for (const kind of KINDS) writeKind(doc, kind, from.lists[kind], to.lists[kind])
    if (!was) mended.delete(doc)
  }, origin)
}

/** Cuts folders loose from parents that are gone, and from circles that two people made together. */
function mendGroups(groups: Thing[]): Thing[] {
  const byId = new Map(groups.map((g) => [g.id, g])), parent = (g: Thing) => byId.get(g.parentId as string)
  for (const g of groups) {
    if (g.parentId === undefined) continue
    const seen = new Set<string>()
    let up = parent(g)
    while (up && up.id !== g.id && !seen.has(up.id) && seen.size < 100) { seen.add(up.id); up = parent(up) }
    if (!parent(g) || up?.id === g.id || seen.size >= 100) { const { parentId: _gone, ...rest } = g; byId.set(g.id, rest as Thing) }
  }
  return [...byId.values()]
}
/** Members of a folder next to each other, as `tidyGroups` in model.ts does it: at the highest one, or at a frame, which has to stay beneath its contents. */
function gathered(els: Thing[], groups: Thing[]): Thing[] {
  if (!groups.length) return els
  const parents = new Map(groups.map((g) => [g.id, g.parentId as string | undefined])), known = new Map<string, string[]>(), none: string[] = []
  const path = (id: unknown): string[] => {
    if (typeof id !== 'string') return none
    let p = known.get(id)
    if (!p) { p = []; for (let g: string | undefined = id; g; g = parents.get(g)) p.unshift(g); known.set(id, p) }
    return p
  }
  const left = new Set<string>()
  let prev = none, split = false
  for (const e of els) {
    const p = path(e.groupId)
    if (p === prev) continue
    let k = 0
    while (k < prev.length && prev[k] === p[k]) k++
    for (const id of prev.slice(k)) left.add(id)
    if ((split = p.slice(k).some((id) => left.has(id)))) break
    prev = p
  }
  if (!split) return els
  const at = new Map<string, number>(), framed = new Set<string>()
  els.forEach((e, i) => { for (const id of path(e.groupId)) { if (!framed.has(id)) at.set(id, i); if (e.type === 'frame') framed.add(id) } })
  return els.map((e, i) => ({ e, way: [...path(e.groupId).map((id) => at.get(id)!), i] })).sort((a, b) => {
    let k = 0
    while (a.way[k] === b.way[k] && k < a.way.length - 1 && k < b.way.length - 1) k++
    return a.way[k] - b.way[k]
  }).map((x) => x.e)
}

/** Docs that were not sound when they were last read. */
const mended = new WeakSet<Y.Doc>()

/** The board as in its file. Always one that `parseBoard` accepts, whatever was merged. */
export function readBoard(doc: Y.Doc): BoardJson {
  const pages = entries(doc, 'pages')
  let count = 0, sound = pages.length > 0
  if (!sound) pages.push({ key: '', page: '', value: { id: FIRST, background: BACKGROUND } })
  const first = pages[0].value.id, on = new Map(pages.map((p) => [p.value.id, { elements: [] as Thing[], groups: [] as Thing[] }]))
  for (const kind of ['elements', 'groups'] as const) {
    const lost: Entry[] = []
    for (const e of entries(doc, kind)) {
      if (kind === 'elements' && ++count > MAX_ELEMENTS) break
      const p = on.get(e.page)
      if (p) p[kind].push(e.value); else lost.push(e)
    }
    if (lost.length) sound = false
    // What was put on a page that someone else removed goes on top of the first one.
    for (const e of lost.sort((a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : 0))) on.get(first)![kind].push(e.value)
  }
  const content = (id: string) => {
    const p = on.get(id)!, groups = mendGroups(p.groups), ids = new Set(groups.map((g) => g.id))
    const elements = p.elements.map((e) => { if (e.groupId === undefined || ids.has(e.groupId as string)) return e; const { groupId: _gone, ...rest } = e; return rest as Thing })
    const together = gathered(elements, groups)
    if (!together.every((e, i) => e === p.elements[i]) || !groups.every((g, i) => g === p.groups[i])) sound = false
    return { groups, elements: together }
  }
  const named = (kind: Kind) => entries(doc, kind).map((e) => e.value)
  const { version, '': keys, ...unknown } = Object.fromEntries(doc.getMap('fields').entries()), { background, ...page } = withoutLists(pages[0].value)
  const board = arranged({
    ...unknown, type: 'canvas-board', version: version === 2 || pages.length > 1 ? 2 : 1, background, ...(first !== FIRST || Object.keys(page).length > 1 ? { page } : {}),
    ...content(first), colors: named('colors'), sizes: named('sizes'), fonts: named('fonts'),
    pages: pages.slice(1).map(({ value }) => arranged({ ...value, ...content(value.id) }, PAGE_KEYS, 'elements' in value ? Object.keys(value) : null))
  }, FILE_KEYS, keys)
  if (sound) mended.delete(doc); else mended.add(doc)
  return board
}

/**
 * Ids that `parseBoard` leaves alone. It gives new random ones to things without a usable id, which would be other ones for each
 * person. Files written by the app come through unchanged.
 */
function settled(board: BoardJson): BoardJson {
  const used = new Set<string>(), pageIds = new Set<string>()
  const free = (id: unknown, taken: Set<string>, or: string) => {
    const stem = (typeof id === 'string' ? id.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 50) : '') || or
    let next = stem
    for (let i = 2; taken.has(next); i++) next = `${stem}-${i}`
    return next
  }
  const content = (p: Raw): Raw => {
    const els = p.elements as Raw[], renamed = new Map<string, string>()
    let elements = els.map((e): Raw => {
      const id = safeId(e.id) && !used.has(e.id) ? e.id : free(e.id, used, 'element')
      used.add(id)
      // Others mean the first one with an id.
      if (typeof e.id === 'string' && !renamed.has(e.id)) renamed.set(e.id, id)
      return id === e.id ? e : { ...e, id }
    })
    if (elements.some((e, i) => e !== els[i])) {
      const to = (id: unknown) => renamed.get(id as string) ?? id
      elements = elements.map((e) => ({
        ...e, ...(e.frameId ? { frameId: to(e.frameId) } : {}), ...(e.source ? { source: to(e.source) } : {}),
        ...(isObj(e.aBind) ? { aBind: { ...e.aBind, id: to(e.aBind.id) } } : {}), ...(isObj(e.bBind) ? { bBind: { ...e.bBind, id: to(e.bBind.id) } } : {})
      }))
    }
    const groups: Thing[] = [], names = new Map<string, string>()
    const add = (g: Thing) => {
      if (names.has(g.id)) return
      const id = used.has(g.id) ? free(g.id, used, 'group') : g.id
      used.add(id)
      names.set(g.id, id)
      groups.push(id === g.id ? g : { ...g, id })
    }
    listOf(p.groups).forEach(add)
    for (const { groupId } of elements) if (typeof groupId === 'string' && groupId) add({ id: groupId, name: 'Group' })
    if (!groups.length) return elements.every((e, i) => e === els[i]) ? p : { ...p, elements }
    const to = <T extends Raw>(o: T, keys: string[]): T => (keys.some((k) => (names.get(o[k] as string) ?? o[k]) !== o[k]) ? { ...o, ...Object.fromEntries(keys.flatMap((k) => (o[k] === undefined ? [] : [[k, names.get(o[k] as string) ?? o[k]]]))) } : o)
    return { ...p, elements: elements.map((e) => to(e, ['groupId'])), groups: groups.map((g) => to(g, ['parentId', 'instance', 'source'])) }
  }
  const pageOf = (p: Raw): Raw => { const id = safeId(p.id) && !pageIds.has(p.id) ? p.id : free(p.id, pageIds, 'page'); pageIds.add(id); return id === p.id ? p : { ...p, id } }
  const page = isObj(board.page) ? pageOf(board.page) : undefined
  if (!page) pageIds.add(FIRST)
  const named = Object.fromEntries(['colors', 'sizes', 'fonts'].flatMap((k) => { const all = listOf(board[k]), ids = new Set(all.map((x) => x.id)); return ids.size === (board[k] as unknown[] | undefined)?.length ? [] : board[k] === undefined ? [] : [[k, all.filter((x) => ids.delete(x.id))]] }))
  return { ...content(board), ...named, ...(page ? { page } : {}), ...(Array.isArray(board.pages) ? { pages: board.pages.filter(isObj).map((p) => content(pageOf(p))) } : {}) }
}

/** Reads a board file and checks what live editing needs. `parseBoard` checks the rest wherever it is shown. */
export function boardFrom(content: string): BoardJson {
  // As in `parseBoard`: trimming removes a byte order mark too, and an empty file is an empty board.
  const json = content.trim()
  if (!json) return EMPTY
  let board: unknown
  try { board = JSON.parse(json) } catch { throw new Error('This board file is damaged or incomplete.') }
  if (!isObj(board) || board.type !== 'canvas-board') throw new Error('This is not a Canvas board file.')
  if (board.version !== 1 && board.version !== 2) throw new Error('This board uses a format version that cannot be read.')
  let count = 0
  for (const { elements } of [board, ...(Array.isArray(board.pages) ? board.pages.filter(isObj) : [])]) {
    if (!Array.isArray(elements)) throw new Error('This is not a Canvas board file.')
    if (!elements.every((e) => isObj(e) && placed(e))) throw new Error('This board file contains a damaged element.')
    if ((count += elements.length) > MAX_ELEMENTS) throw new Error(`This board has more than ${MAX_ELEMENTS} elements.`)
  }
  return settled(board)
}

/** The same layout as `serializeBoard`: one element in each line. */
const rows = (list: unknown[], row: (item: never) => string) => (list.length ? `[\n${list.map((x) => row(x as never)).join(',\n')}\n]` : '[]')
export const boardFile = (board: BoardJson): string =>
  `{\n${Object.entries(board).flatMap(([k, v]) => (v === undefined ? [] : [`${JSON.stringify(k)}: ${Array.isArray(v) ? rows(v, k === 'pages' ? boardFile : (x) => JSON.stringify(x)) : JSON.stringify(v)}`])).join(',\n')}\n}`

/**
 * The content of the file. For files that the app wrote it is the same to the byte when nobody edited. Files made by others can
 * have other spaces, or line endings of several kinds, so the room writes nothing before the first edit.
 */
export function fileOfDoc(doc: Y.Doc, kind: LiveKind): string {
  if (kind === 'canvas') return boardFile(readBoard(doc))
  const eol = doc.getMap('fields').get('eol')
  return eol === '\r\n' || eol === '\r' ? readText(doc).replaceAll('\n', eol) : readText(doc)
}

/** Gives the doc the content of a file. A doc that has some already only gets the differences, so cursors and the edits of others stay. */
export function fillDoc(doc: Y.Doc, kind: LiveKind, content: string, origin?: unknown): void {
  if (kind === 'canvas') return writeBoard(doc, boardFrom(content), origin)
  doc.transact(() => {
    const eol = content.includes('\r\n') ? '\r\n' : content.includes('\r') && !content.includes('\n') ? '\r' : undefined, fields = doc.getMap('fields')
    if (fields.get('eol') !== eol) { if (eol) fields.set('eol', eol); else fields.delete('eol') }
    writeText(doc, content, origin)
  }, origin)
}

// ---- Pictures ----

const LARGE = 16 * 1024
/** Something a person wrote that looks like a reference gets one more `blob:` in the doc, so it can never be taken for one. */
const REF = /^blob:([\w.+-]+\/[\w.+-]+);([0-9a-f]{64})$/, LOOKS = /^(?:blob:)+[\w.+-]+\/[\w.+-]+;[0-9a-f]{64}$/
/** The picture a string stands for, or null when it is no reference. */
export function blobOf(v: unknown): { mime: string; sha: string } | null {
  const m = typeof v === 'string' && v.length < 300 ? REF.exec(v) : null
  return m && { mime: m[1], sha: m[2] }
}
/** The hash of each picture that a text, such as the content of a board, refers to, as often as it does. */
export const blobsIn = (text: string): string[] => Array.from(text.matchAll(/blob:[\w.+-]+\/[\w.+-]+;([0-9a-f]{64})/g), (m) => m[1])

const special = (v: unknown): boolean => (typeof v === 'string' ? v.startsWith('data:') || v.startsWith('blob:') : typeof v === 'object' && v !== null && (Array.isArray(v) ? v : Object.values(v)).some(special))
/** Replaces such strings anywhere in a value. What has none stays the same object. */
async function eachString(v: unknown, fn: (s: string) => string | Promise<string>): Promise<unknown> {
  if (typeof v === 'string') return fn(v)
  let copy: Raw | undefined
  for (const [k, x] of Object.entries(v as Raw)) {
    const next = special(x) ? await eachString(x, fn) : x
    if (next !== x) (copy ??= (Array.isArray(v) ? [...v] : { ...(v as Raw) }) as Raw)[k] = next
  }
  return copy ?? v
}
function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Takes large pictures out of a board, or out of anything else, and leaves references. */
export async function detach(board: BoardJson, put: (sha: string, bytes: Uint8Array, mime: string) => Promise<void>): Promise<BoardJson> {
  const done = new Map<string, string>()
  return (await eachString(board, async (s) => {
    if (s.startsWith('blob:')) return LOOKS.test(s) ? `blob:${s}` : s
    const m = s.length > LARGE ? /^data:([\w.+-]+\/[\w.+-]+);base64,/.exec(s) : null, known = done.get(s)
    if (!m || known) return known ?? s
    let binary: string
    try { binary = atob(s.slice(m[0].length)) } catch { return s }
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    // It has to come back exactly as it was.
    if (btoa(binary) !== s.slice(m[0].length)) return s
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join(''), ref = `blob:${m[1]};${sha}`
    await put(sha, bytes, m[1])
    done.set(s, ref)
    return ref
  })) as BoardJson
}

/** Puts pictures back. A reference stays when `get` has nothing for it. */
export async function attach(board: BoardJson, get: (sha: string) => Promise<Uint8Array | null>): Promise<BoardJson> {
  const done = new Map<string, string>()
  return (await eachString(board, async (s) => {
    const ref = blobOf(s)
    if (!ref) return LOOKS.test(s) ? s.slice(5) : s
    const known = done.get(s)
    if (known) return known
    const bytes = await get(ref.sha)
    if (!bytes) return s
    const url = `data:${ref.mime};base64,${toBase64(bytes)}`
    done.set(s, url)
    return url
  })) as BoardJson
}
