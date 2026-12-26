import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Creates elements and returns their ids by ref. */
async function draw(app: Harness, elements: object[], more: object = {}) {
  const { created } = await app.call('create_elements', { elements, ...more })
  return Object.fromEntries(created.map((e: { ref: string; id: string }) => [e.ref, e.id])) as Record<string, string>
}
const read = async (app: Harness, args: object = {}) => (await app.call('read_elements', { detail: 'full', ...args })).elements
const one = async (app: Harness, id: string) => (await read(app, { ids: [id] }))[0]
const undo = (app: Harness, args: object = {}) => app.call('undo_redo', { action: 'undo', ...args })

test('offers a small, well-described set of tools', async ({ app }) => {
  expect(app.tools.length).toBeLessThan(40)
  for (const t of app.tools) {
    expect(t.name).toMatch(/^[a-z_]{3,40}$/)
    expect(t.description.length).toBeGreaterThan(30)
    expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
  }
  expect(new Set(app.tools.map((t) => t.name)).size).toBe(app.tools.length)
  expect(app.tools.filter((t) => t.readOnly).map((t) => t.name).sort()).toEqual(['get_board', 'get_design_guide', 'get_status', 'get_sync_status', 'list_folder', 'list_fonts', 'read_elements', 'read_text', 'take_picture'])
  await expect(app.call('nope')).rejects.toThrow('There is no command named "nope"')
})

test('works with a page that was never shown and has no tabs', async ({ app, page }) => {
  await app.hide()
  expect(await app.call('get_status')).toEqual({ documents: [], library: null, panels: { files: false, layers: true, properties: true }, theme: 'system', auto_save: false })
  for (const [name, args] of [['get_board', {}], ['read_text', {}], ['save_document', {}], ['take_picture', {}], ['close_document', {}], ['undo_redo', { action: 'undo' }], ['create_elements', { elements: [{ type: 'frame' }] }]] as const)
    await expect(app.call(name, args), name).rejects.toThrow('No document is open')
  await app.call('show_window')
  expect(app.shown).toBe(1)

  const board = await app.call('create_document', { kind: 'board' })
  expect((await app.call('get_board')).view.never_shown).toBe(true)
  await draw(app, [{ type: 'rectangle', x: 5000, y: 5000, width: 400, height: 200 }, { type: 'image', src: PIXEL }, { type: 'markdown', content: '# Hidden' }])
  const { q, w, k } = await draw(app, [{ type: 'path', ref: 'q', points: [[0, 0], { x: 90, y: 40, smooth: true }, [0, 90]], closed: true }, { type: 'cloud', ref: 'w', x: 300, y: 0, text: 'Hidden cloud' }, { type: 'arrow', ref: 'k', route: 'elbow', from: { element: 'q' }, to: { element: 'w' } }])
  await app.call('arrange_elements', { ids: [q, w], action: 'flip_horizontal' })
  expect(await one(app, k)).toMatchObject({ route: 'elbow', from: { element: q, side: 'left' }, to: { element: w, side: 'right' } })
  await undo(app, { steps: 2 })
  // Camera commands use a default size, and the first real layout must not be needed.
  const aimed = await app.call('set_board', { camera: { x: 100, y: 50, zoom: 2 } })
  expect(aimed.view).toEqual({ x: -220, y: -150, width: 640, height: 400, zoom: 2 })
  const { view, content_bounds: all } = await app.call('set_board', { fit: [] })
  expect(view.x).toBeLessThan(all.x)
  expect(view.x + view.width).toBeGreaterThan(all.x + all.width)
  expect((await app.call('take_picture')).image).toMatch(/^iVBOR/)
  expect(app.converted.at(-1)!.svg).toMatch(/>Hidden<\/t(ext|span)>/)

  const md = await app.call('create_document', { kind: 'markdown', text: '# One' })
  await app.call('edit_text', { edits: [{ old: 'One', new: 'Two' }] })
  expect((await undo(app)).can_redo).toBe(true)
  expect((await app.call('read_text')).text).toBe('# One')
  expect((await app.call('take_picture')).image).toMatch(/^iVBOR/)
  await app.call('save_document', { path: join(app.dir, 'hidden.md') })
  await app.call('close_document')
  await app.call('close_document', { document: board.id, unsaved: 'discard' })
  expect((await app.call('get_status')).documents).toEqual([])
  expect(md.kind).toBe('markdown')
  expect(app.prompts).toBe(0)
  await expect(page.getByText('What are you making?')).toBeVisible()
})

test('creates, edits, saves, exports and closes text documents without dialogs', async ({ app, page }) => {
  const path = join(app.dir, 'plan.md')
  const made = await app.call('create_document', { kind: 'markdown', path, text: '# Plan\n\none two two\n' })
  expect(made).toMatchObject({ name: 'plan.md', kind: 'markdown', path, unsaved: false, active: true })
  await expect(page.locator('.paper h1')).toHaveText('Plan')
  await expect(app.call('create_document', { kind: 'html', path })).rejects.toThrow('path must end in .html')
  await expect(app.call('create_document', { kind: 'markdown', path, overwrite: true })).rejects.toThrow('open in another tab')

  await expect(app.call('edit_text', { edits: [{ old: 'one', new: '1' }, { old: 'two', new: '2' }] })).rejects.toThrow('edits[1].old occurs 2 times')
  await expect(app.call('edit_text', { edits: [{ old: 'three', new: '3' }] })).rejects.toThrow('edits[0].old was not found')
  await expect(app.call('edit_text', {})).rejects.toThrow('either text or edits')
  expect((await app.call('read_text')).text).toBe('# Plan\n\none two two\n')

  await app.call('edit_text', { edits: [{ old: 'one', new: '1' }, { old: 'two', new: '$& 😀', all: true }] })
  await app.call('edit_text', { edits: [{ old: '1', new: '9' }] })
  await expect(page.locator('.paper')).toContainText('9 $& 😀 $& 😀')
  // Each command is one step, even in quick succession.
  await undo(app)
  expect((await app.call('read_text')).text).toBe('# Plan\n\n1 $& 😀 $& 😀\n')
  expect(await undo(app)).toEqual({ steps_done: 1, can_undo: false, can_redo: true })
  expect((await app.call('get_status')).documents[0].unsaved).toBe(false)
  await app.call('undo_redo', { action: 'redo', steps: 2 })

  // Parts never split a character that takes two code units.
  const text = (await app.call('edit_text', { text: '😀'.repeat(150) }), '😀'.repeat(150))
  let got = '', offset: number | null = 0
  while (offset !== null) { const part: { text: string; next_offset: number | null } = await app.call('read_text', { offset, limit: 101 }); got += part.text; offset = part.next_offset }
  expect(got).toBe(text)

  await expect(app.call('close_document')).rejects.toThrow('has unsaved changes')
  await app.call('save_document')
  expect(readFileSync(path, 'utf8')).toBe(text)
  writeFileSync(join(app.dir, 'taken.md'), 'mine')
  await expect(app.call('save_document', { path: join(app.dir, 'taken.md') })).rejects.toThrow('already exists')
  expect(readFileSync(join(app.dir, 'taken.md'), 'utf8')).toBe('mine')
  expect(await app.call('save_document', { path: join(app.dir, 'taken.md'), overwrite: true })).toMatchObject({ name: 'taken.md', unsaved: false })

  for (const ending of ['pdf', 'png', 'svg', 'html']) {
    const out = join(app.dir, `out.${ending}`)
    expect(await app.call('export_document', { path: out })).toEqual({ path: out, format: ending })
    expect(readFileSync(out).length).toBeGreaterThan(0)
    await expect(app.call('export_document', { path: out })).rejects.toThrow('already exists')
  }
  await expect(app.call('export_document', { path: join(app.dir, 'out.gif') })).rejects.toThrow('must end in .pdf')

  await app.call('show_document', { document: made.id, view: 'preview' })
  await expect(page.locator('.document-panes')).toHaveClass(/preview/)
  await app.call('edit_text', { text: 'gone' })
  await app.call('close_document', { unsaved: 'save' })
  expect(readFileSync(join(app.dir, 'taken.md'), 'utf8')).toBe('gone')
  expect(await app.call('open_document', { path })).toMatchObject({ path, active: true })
  await app.call('edit_text', { text: 'dropped' })
  expect(await app.call('open_document', { path })).toMatchObject({ already_open: true, unsaved: true })
  await app.call('close_document', { unsaved: 'discard' })
  expect(readFileSync(path, 'utf8')).toBe(text)
  writeFileSync(join(app.dir, 'bad.board'), '{')
  await expect(app.call('open_document', { path: join(app.dir, 'bad.board') })).rejects.toThrow('damaged')
  await expect(app.call('open_document', { path: 'relative.md' })).rejects.toThrow('path cannot be "relative.md"')
  expect(app.prompts).toBe(0)
})

test('creates every element type in one step with measured sizes and bound connectors', async ({ app, page }) => {
  writeFileSync(join(app.dir, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40"/></svg>')
  writeFileSync(join(app.dir, 'card.md'), '# From file')
  await app.call('create_document', { kind: 'board' })
  const { created } = await app.call('create_elements', { elements: [
    { type: 'frame', ref: 'f', name: 'Area', x: 0, y: 0, width: 800, height: 600 },
    { type: 'rectangle', ref: 'a', x: 40, y: 40, text: 'Start', fill: 'none' },
    { type: 'diamond', ref: 'b', x: 400, y: 40, text: 'A question that is long enough to need several lines in here' },
    { type: 'arrow', ref: 'ab', from: { element: 'a' }, to: { element: 'b' } },
    { type: 'line', from: { element: 'a', side: 'bottom' }, to: { x: 90, y: 400 }, dash: 'dashed' },
    { type: 'text', ref: 't', x: 40, y: 500, text: 'word '.repeat(60).trim() },
    { type: 'text', ref: 's', x: 40, y: 450, text: 'short', font_size: 20 },
    { type: 'sticky', ref: 'n', text: 'Note' }, { type: 'ellipse' }, { type: 'triangle' }, { type: 'star' },
    { type: 'drawing', ref: 'd', points: [[10, 10], [30, 50, 0.8], [60, 20]] },
    { type: 'image', ref: 'i', path: join(app.dir, 'dot.svg'), width: 120 }, { type: 'image', src: PIXEL },
    { type: 'markdown', ref: 'm', path: join(app.dir, 'card.md') }, { type: 'html', content: '<b>Hi</b>', name: 'Page' }
  ] })
  expect(created).toHaveLength(16)
  const by = Object.fromEntries(created.filter((e: { ref?: string }) => e.ref).map((e: { ref: string }) => [e.ref, e]))
  expect(by.t).toMatchObject({ width: 600 })
  expect(by.t.height).toBeGreaterThan(50)
  expect(by.s).toMatchObject({ height: 27 })
  expect(by.s.width).toBeLessThan(80)
  expect(by.b.height).toBeGreaterThan(100)
  expect(by.i).toMatchObject({ width: 120, height: 80 })
  expect(by.d).toMatchObject({ x: 10, y: 10, width: 50, height: 40 })
  const [arrow] = await read(app, { ids: [by.ab.id] })
  expect(arrow).toMatchObject({ type: 'arrow', arrows: 'end', from: { element: by.a.id, side: 'right' }, to: { element: by.b.id, side: 'left' } })
  expect(await one(app, by.m.id)).toMatchObject({ name: 'card.md', content: '# From file' })
  expect((await app.call('get_board')).types).toEqual({ frame: 1, rectangle: 1, diamond: 1, arrow: 1, line: 1, text: 2, sticky: 1, ellipse: 1, triangle: 1, star: 1, drawing: 1, image: 2, markdown: 1, html: 1 })
  await page.locator(`[data-element="${by.m.id}"] h1`).waitFor({ state: 'attached' })

  // Elements without a position line up to the right of the rest without touching.
  const placed = created.filter((e: { x: number }) => e.x > 800).sort((p: { x: number }, q: { x: number }) => p.x - q.x)
  expect(placed).toHaveLength(8)
  for (let i = 1; i < placed.length; i++) expect(placed[i].x).toBeGreaterThanOrEqual(placed[i - 1].x + placed[i - 1].width + 40)

  expect(await undo(app)).toEqual({ steps_done: 1, changed_pages: ['page-1'], can_undo: false, can_redo: true })
  expect((await app.call('get_status')).documents[0]).toMatchObject({ elements: 0, unsaved: false })
  await app.call('undo_redo', { action: 'redo' })
  const saved = join(app.dir, 'all.board')
  await app.call('save_document', { path: saved })
  await app.call('close_document')
  expect(await app.call('open_document', { path: saved })).toMatchObject({ elements: 16 })
})

test('refuses bad input by name and leaves the board alone', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { a } = await draw(app, [{ type: 'rectangle', ref: 'a', x: 0, y: 0 }])
  const { text, line, image } = await draw(app, [{ type: 'image', ref: 'image', src: PIXEL }, { type: 'text', ref: 'text', text: 'hi' }, { type: 'line', ref: 'line', from: { x: 0, y: 0 }, to: { x: 9, y: 9 } }])
  const before = JSON.stringify(await read(app))
  const bad: [string, object, string][] = [
    ['create_elements', { elements: [{ type: 'rectangle', x: 'left', y: 0 }] }, 'elements[0].x must be a number, not "left"'],
    ['create_elements', { elements: [{ type: 'rectangle', x: 1e300, y: 0 }] }, 'elements[0].x must be from'],
    ['create_elements', { elements: [{ type: 'rectangle', x: null, y: 0 }] }, 'elements[0].x must be a number, not null'],
    ['create_elements', { elements: [{ type: 'circle' }] }, 'elements[0].type must be one of rectangle'],
    ['create_elements', { elements: [{ type: 'rectangle' }, { type: 'sticky', colour: 'red' }] }, 'elements[1].colour is not a known field'],
    ['create_elements', { elements: [{ type: 'sticky', radius: 4 }] }, 'elements[0].radius does not apply to type sticky'],
    ['create_elements', { elements: [{ type: 'line', x: 4, y: 4, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }] }, 'Use from and to'],
    ['create_elements', { elements: [{ type: 'rectangle', x: 4 }] }, 'give both x and y'],
    ['create_elements', { elements: [{ type: 'rectangle', fill: 'url(#x)' }] }, 'elements[0].fill cannot be "url(#x)"'],
    ['create_elements', { elements: [{ type: 'rectangle', fill: 'blurple' }] }, 'elements[0].fill is "blurple", which is not a color'],
    ['create_elements', { elements: [{ type: 'rectangle', stroke: 'none' }] }, 'elements[0].stroke is "none"'],
    ['create_elements', { elements: [{ type: 'text' }] }, 'elements[0].text is required'],
    ['create_elements', { elements: [{ type: 'text', text: '  ' }] }, 'elements[0].text must not be empty'],
    ['create_elements', { elements: [{ type: 'arrow', from: { element: 'ghost' }, to: { x: 1, y: 1 } }] }, 'elements[0].from.element: there is no element with the id or ref "ghost"'],
    ['create_elements', { elements: [{ type: 'arrow', from: { element: line }, to: { x: 1, y: 1 } }] }, 'cannot attach to a line'],
    ['create_elements', { elements: [{ type: 'arrow', from: { x: 1, y: 1 }, to: { x: 1, y: 1 } }] }, 'same point'],
    ['create_elements', { elements: [{ type: 'arrow', from: { x: 1 }, to: { x: 1, y: 1 } }] }, 'elements[0].from needs either element, or both x and y'],
    ['create_elements', { elements: [{ type: 'drawing', points: [[0, 0], [1]] }] }, 'elements[0].points[1] must have 2 to 3 items'],
    ['create_elements', { elements: [{ type: 'drawing', points: [[0, 0, 7]] }] }, 'elements[0].points[0][2] is the pressure'],
    ['create_elements', { elements: [{ type: 'drawing', points: [{ x: 0, y: 0 }] }] }, 'elements[0].points[0] must be [x, y] or [x, y, pressure] for type drawing'],
    ['create_elements', { elements: [{ type: 'path' }] }, 'elements[0].points is required for type path'],
    ['create_elements', { elements: [{ type: 'path', points: [[0, 0]] }] }, 'elements[0].points must have 2 to 5000 items for type path'],
    ['create_elements', { elements: [{ type: 'path', points: [[4, 4], [4, 4]] }] }, 'elements[0].points are all at the same place'],
    ['create_elements', { elements: [{ type: 'path', points: [[0, 0], [9, 9, 0.5]] }] }, 'elements[0].points[1] must be [x, y] or {x, y, in, out}'],
    ['create_elements', { elements: [{ type: 'path', points: [[0, 0], { x: 1 }] }] }, 'elements[0].points[1].y is required'],
    ['create_elements', { elements: [{ type: 'path', points: [[0, 0], { x: 1, y: 1, in: { x: 0 } }] }] }, 'elements[0].points[1].in.y is required'],
    ['create_elements', { elements: [{ type: 'path', points: [[0, 0], { x: 1, y: 1, smooth: true, in: { x: 0, y: 0 } }] }] }, 'elements[0].points[1]: give either smooth, or in and out'],
    ['create_elements', { elements: [{ type: 'cloud', radius: 4 }] }, 'elements[0].radius does not apply to type cloud'],
    ['create_elements', { elements: [{ type: 'heart', flip: 'x' }] }, 'elements[0].flip must be one of none, horizontal, vertical, both'],
    ['create_elements', { elements: [{ type: 'sticky', flip: 'both' }] }, 'elements[0].flip does not apply to type sticky'],
    ['create_elements', { elements: [{ type: 'line', from: { x: 0, y: 0 }, to: { x: 9, y: 0 }, route: 'elbow', bend: { x: 4, y: 4 } }] }, 'elements[0].bend needs route "curve", not "elbow"'],
    ['create_elements', { elements: [{ type: 'line', from: { x: 0, y: 0 }, to: { x: 9, y: 0 }, bend: { x: 4 } }] }, 'elements[0].bend.y is required'],
    ['update_elements', { updates: [{ ids: [a], fill: '#ffffff' }, { ids: [line], route: 'round' }] }, 'updates[1].route must be one of straight, curve, elbow'],
    ['update_elements', { updates: [{ ids: [a], route: 'curve' }] }, 'updates[0].route does not apply to type rectangle'],
    ['arrange_elements', { ids: [a], action: 'close_shape' }, 'ids: close_shape needs at least one drawing'],
    ['edit_layers', { action: 'ungroup' }, 'Give either folder or ids for action ungroup'],
    ['edit_layers', { action: 'ungroup', ids: [a] }, 'ids: none of these are in a folder'],
    ['show_document', { document: (await app.call('get_status')).documents[0].id, view: 'split' }, 'a board only has views while a card is open'],
    ['create_elements', { elements: [{ type: 'image' }] }, 'elements[0] needs src or path'],
    ['create_elements', { elements: [{ type: 'image', src: 'https://example.com/a.png' }] }, 'elements[0].src cannot be'],
    ['create_elements', { elements: [{ type: 'image', src: 'data:image/png;base64,AAAA' }] }, 'elements[0].src is not an image'],
    ['create_elements', { elements: [{ type: 'star', ref: 'q' }, { type: 'star', ref: 'q' }] }, '"q" is used twice'],
    ['create_elements', { elements: [] }, 'elements must have 1 to 1000 items'],
    ['create_elements', {}, 'elements is required'],
    ['update_elements', { updates: [{ ids: ['ghost'], x: 1 }] }, 'updates[0].ids: there is no element with the id "ghost"'],
    ['update_elements', { updates: [{ ids: [a], x: 5 }, { ids: [text], text: '' }] }, 'updates[1].text must not be empty'],
    ['update_elements', { updates: [{ ids: [a] }] }, 'no fields to change'],
    ['update_elements', { updates: [{ ids: [image], src: 'data:image/png;base64,AAAA' }] }, 'updates[0].src is not an image'],
    ['transform_elements', { ids: [a], x: 1, dx: 1 }, 'x: give either x or dx'],
    ['transform_elements', { ids: [a, 'ghost'], dx: 1 }, 'ids: nothing on this board has the id "ghost"'],
    ['arrange_elements', { ids: [a], action: 'curve_path' }, 'ids: curve_path needs at least one path'],
    ['arrange_elements', { ids: [a], action: 'spin' }, 'action must be one of'],
    ['delete_elements', { ids: ['ghost'] }, 'nothing on this board has the id'],
    ['edit_layers', { action: 'group' }, 'ids is required for action group'],
    ['edit_layers', { action: 'move', ids: [a], folder: 'ghost' }, 'folder: there is no folder with the id "ghost"'],
    ['set_board', { background: 'inherit' }, 'background is "inherit"'],
    ['set_board', { camera: { zoom: 0 } }, 'camera.zoom must be from'],
    ['get_board', { document: 'ghost' }, 'document: no open document has the id "ghost"'],
    ['read_text', {}, 'is a board. Pass "element"']
  ]
  for (const [name, args, message] of bad) await expect(app.call(name, args), `${name} ${JSON.stringify(args)}`).rejects.toThrow(message)
  expect(JSON.stringify(await read(app))).toBe(before)
  // The two drawing commands above are still the only steps.
  expect(await undo(app, { steps: 9 })).toMatchObject({ steps_done: 2 })
})

test('updates and transforms elements, one undo step each', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { a, b, c, t, f, inside } = await draw(app, [
    { type: 'rectangle', ref: 'a', x: 0, y: 0, width: 100, height: 100 }, { type: 'rectangle', ref: 'b', x: 300, y: 0, width: 100, height: 100 },
    { type: 'arrow', ref: 'c', from: { element: 'a' }, to: { element: 'b' } }, { type: 'text', ref: 't', x: 0, y: 200, text: 'Hello there', font_size: 20 },
    { type: 'frame', ref: 'f', x: 1000, y: 0, width: 400, height: 300 }, { type: 'sticky', ref: 'inside', x: 1050, y: 50, width: 100 }
  ])
  const steps = async () => { let n = 0; while ((await undo(app)).steps_done) n++; await app.call('undo_redo', { action: 'redo', steps: 200 }); return n }

  const { changed, count } = await app.call('update_elements', { updates: [{ ids: [a, b], fill: '#ff0000', y: 50 }, { ids: [t], text: 'A much longer line of text', bold: true }, { ids: [a], name: 'First', rotation: -90 }] })
  expect(count).toBe(4)
  expect(changed.map((e: { id: string }) => e.id).sort()).toEqual([a, b, c, t].sort())
  expect(await one(app, a)).toMatchObject({ fill: '#ff0000', y: 50, name: 'First', rotation: 270 })
  expect(await one(app, t)).toMatchObject({ bold: true, height: 27 })
  expect(await steps()).toBe(2)
  // Repeating a change is not a step.
  expect(await app.call('update_elements', { updates: [{ ids: [a, b], fill: '#ff0000' }] })).toEqual({ changed: [], count: 0 })
  expect(await steps()).toBe(2)
  await app.call('update_elements', { updates: [{ ids: [a], rotation: 0 }, { ids: [c], to: { element: b, side: 'top' }, arrows: 'both' }, { ids: [t], width: 80 }] })
  expect(await one(app, c)).toMatchObject({ to: { element: b, side: 'top', x: 350, y: 50 }, arrows: 'both' })
  expect((await one(app, t)).height).toBeGreaterThan(50)

  // Contents go with a frame, connectors with their elements.
  await app.call('transform_elements', { ids: [f], x: 2000, dy: 10 })
  expect(await one(app, inside)).toMatchObject({ x: 2050, y: 60 })
  expect((await one(app, f)).contents.ids).toEqual([inside])
  await app.call('transform_elements', { ids: [a, b], dx: 10, dy: 20 })
  expect(await one(app, c)).toMatchObject({ from: { element: a }, to: { element: b, x: 360, y: 70 } })
  expect((await app.call('transform_elements', { ids: [a, b], width: 800 })).bounds).toEqual({ x: 10, y: 70, width: 800, height: 200 })
  expect(await one(app, b)).toMatchObject({ x: 610, width: 200, height: 200 })
  const turned = await app.call('transform_elements', { ids: [a, b], rotate_by: 90, x: 0, y: 0 })
  expect(turned.bounds).toEqual({ x: 0, y: 0, width: 200, height: 800 })
  await app.call('update_elements', { updates: [{ ids: [t], width: 300 }] })
  await app.call('transform_elements', { ids: [t], width: 600 })
  expect(await one(app, t)).toMatchObject({ font_size: 40, width: 600 })
  expect(await steps()).toBe(9)

  // Snapping reports what it lined up with.
  const { p, q } = await draw(app, [{ type: 'rectangle', ref: 'p', x: 5000, y: 5000, width: 100, height: 100 }, { type: 'rectangle', ref: 'q', x: 5400, y: 5200, width: 100, height: 100 }])
  const { snapped } = await app.call('transform_elements', { ids: [q], y: 5005, snap: { to: 'objects' } })
  expect(snapped.moved_by).toEqual({ x: 0, y: -5 })
  expect(snapped.to).toContainEqual({ axis: 'y', kind: 'aligned', at: 5000, elements: [p] })
  expect(await one(app, q)).toMatchObject({ y: 5000 })
  const grid = await app.call('create_elements', { elements: [{ type: 'star', x: 9003, y: 9018 }, { type: 'star', x: 9203, y: 9018 }], snap: { to: 'grid' } })
  expect(grid.created).toMatchObject([{ x: 9000, y: 9020 }, { x: 9200, y: 9020 }])
  expect(grid.snapped.to).toContainEqual({ axis: 'x', kind: 'grid', at: 9000 })

  // Locked elements hold still until unlocked.
  await app.call('edit_layers', { action: 'lock', ids: [p] })
  for (const [name, args] of [['transform_elements', { ids: [p], dx: 5 }], ['delete_elements', { ids: [p] }], ['update_elements', { updates: [{ ids: [p], x: 5 }] }]] as const) await expect(app.call(name, args)).rejects.toThrow('locked')
  await app.call('update_elements', { updates: [{ ids: [p], locked: false, x: 5100 }] })
  expect(await one(app, p)).toMatchObject({ x: 5100 })
})

test('arranges, duplicates, deletes and organizes layers', async ({ app }) => {
  const first = await app.call('create_document', { kind: 'board' })
  const { a, b, c, d } = await draw(app, ['a', 'b', 'c', 'd'].map((ref, i) => ({ type: 'rectangle', ref, x: i * i * 100, y: i * 10, width: 50, height: 50 })))
  const order = async () => (await read(app)).map((e: { id: string }) => e.id)
  await app.call('select_elements', { ids: [d] })
  await app.call('arrange_elements', { ids: [a, b, c], action: 'align_top' })
  expect((await read(app, { ids: [a, b, c] })).map((e: { y: number }) => e.y)).toEqual([0, 0, 0])
  await app.call('arrange_elements', { ids: [a, b, c], action: 'distribute_x' })
  expect((await one(app, b)).x).toBe(200)
  expect(await app.call('arrange_elements', { ids: [a, b, c], action: 'distribute_x' })).toMatchObject({ done: false })
  await app.call('arrange_elements', { ids: [a], action: 'bring_to_front' })
  expect(await order()).toEqual([b, c, d, a])
  // The person's selection is not disturbed.
  expect((await app.call('get_board')).selection.ids).toEqual([d])

  const { folder: inner } = await app.call('edit_layers', { action: 'group', ids: [b, c], name: 'Inner' })
  const { folder: outer } = await app.call('edit_layers', { action: 'group', ids: [inner], name: 'Outer' })
  expect((await app.call('get_board')).folders).toEqual(expect.arrayContaining([{ id: inner, name: 'Inner', parent: outer, elements: 2 }, { id: outer, name: 'Outer', elements: 2 }]))
  await expect(app.call('edit_layers', { action: 'move', ids: [outer], folder: inner })).rejects.toThrow('cannot be moved into itself')
  await expect(app.call('edit_layers', { action: 'move', ids: [a], folder: null, below: b })).rejects.toThrow('not directly inside the top level')
  await app.call('edit_layers', { action: 'move', ids: [a], below: c })
  expect(await order()).toEqual([b, a, c, d])
  expect((await one(app, a)).folder).toBe(inner)
  await app.call('edit_layers', { action: 'rename', ids: [inner], name: 'Core' })
  await app.call('edit_layers', { action: 'rename', ids: [a], name: 'Box' })
  await app.call('edit_layers', { action: 'hide', ids: [outer] })
  expect(await read(app, { visible_only: true })).toHaveLength(1)
  await app.call('edit_layers', { action: 'show', ids: [outer] })
  expect((await read(app, { folder: outer })).map((e: { id: string }) => e.id)).toEqual([b, a, c])

  // Only the named folder goes, even when its parent holds nothing else.
  await app.call('edit_layers', { action: 'ungroup', folder: inner })
  expect((await app.call('get_board')).folders).toEqual([{ id: outer, name: 'Outer', elements: 3 }])
  expect(await order()).toEqual([b, a, c, d])

  const { created } = await app.call('duplicate_elements', { ids: [outer], dx: 0, dy: 500 })
  expect(created.map((e: { from: string }) => e.from)).toEqual([b, a, c])
  expect((await one(app, created[0].id)).y).toBe((await one(app, b)).y + 500)
  expect((await app.call('get_board')).folders).toHaveLength(2)

  // Another, background board.
  const second = await app.call('create_document', { kind: 'board' })
  await app.call('duplicate_elements', { document: first.id, ids: [a, d], to_document: second.id })
  expect((await app.call('get_status')).documents).toMatchObject([{ id: first.id, elements: 7, active: false }, { id: second.id, elements: 2, active: true }])
  expect(await read(app, { search: 'box' })).toHaveLength(1)

  expect((await app.call('delete_elements', { document: first.id, ids: [outer] })).deleted.count).toBe(3)
  await undo(app, { document: first.id })
  expect((await app.call('get_status')).documents[0].elements).toBe(7)
})

const SHAPES = ['rectangle', 'ellipse', 'diamond', 'triangle', 'star', 'right-triangle', 'pentagon', 'hexagon', 'octagon', 'parallelogram', 'trapezoid', 'cylinder', 'cloud', 'speech-bubble', 'heart', 'cross', 'block-arrow']
const steps = async (app: Harness) => { let n = 0; while ((await undo(app)).steps_done) n++; await app.call('undo_redo', { action: 'redo', steps: 200 }); return n }
/** Saves the board to a new file and returns its elements as they are stored. */
async function stored(app: Harness, name: string) {
  const path = join(app.dir, `${name}.board`)
  await app.call('save_document', { path, overwrite: true })
  return JSON.parse(readFileSync(path, 'utf8')).elements
}
/** Every number in two values may differ by what rounding to hundredths takes away. */
function close(a: unknown, b: unknown, at = '') {
  if (typeof a === 'number' && typeof b === 'number') return expect(Math.abs(a - b), `${at}: ${a} and ${b}`).toBeLessThan(0.021)
  if (typeof a !== 'object' || !a || !b) return expect(b, at).toEqual(a)
  expect(Object.keys(b as object).sort(), at).toEqual(Object.keys(a).sort())
  for (const [k, v] of Object.entries(a)) close(v, (b as Record<string, unknown>)[k], `${at}.${k}`)
}
const WAVE = [{ x: 0, y: 50, out: { x: 30, y: -40 } }, { x: 100, y: 50, in: { x: 70, y: -40 }, out: { x: 130, y: 140 } }, { x: 200, y: 50, in: { x: 170, y: 140 } }]

test('gives every type back in the fields that create the same element again', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  await draw(app, [
    { type: 'frame', ref: 'f', name: 'Area', x: -20, y: -20, width: 3000, height: 200, fill: '#eeeeee' },
    ...SHAPES.map((type, i) => ({ type, ref: type, x: i * 170, y: 0, width: 141.37, height: 90, rotation: i * 10, flip: ['none', 'horizontal', 'vertical', 'both'][i % 4], text: type, bold: i % 2 > 0, fill: i % 3 ? '#ffd9d6' : 'none', stroke_width: i % 5, dash: ['solid', 'dashed', 'dotted'][i % 3], opacity: 0.5 })),
    { type: 'rectangle', ref: 'round', x: 0, y: 300, radius: 24, name: 'Round', locked: true }, { type: 'sticky', x: 200, y: 300, text: 'Note', text_align: 'right', rotation: 30 },
    { type: 'text', x: 400, y: 300, text: 'Two\nlines', font_size: 33, text_color: '#d93a34', font_weight: 650, line_height: 1.06, letter_spacing: -0.032 }, { type: 'text', x: 600, y: 300, width: 90, text: 'wraps in a narrow box' },
    { type: 'drawing', points: [[800, 300, 0.2], [830.123, 350, 0.9], [860, 310, 0.5]], rotation: 45, stroke: '#1e9e62', stroke_width: 7 }, { type: 'drawing', points: [[900, 300], [990, 300]] }, { type: 'drawing', points: [[1000, 300]] },
    { type: 'path', ref: 'wave', points: WAVE, x: 1100, y: 300, rotation: 20, stroke: '#7c3aed' }, { type: 'path', points: WAVE, closed: true, fill: '#ffe58a', dash: 'dotted', stroke_width: 0 },
    { type: 'path', points: [[1400, 300], [1500, 300]] }, { type: 'path', closed: true, points: [[1600, 300], { x: 1700, y: 310.5, smooth: true }, [1650, 400]], fill: 'none' },
    { type: 'image', src: PIXEL, x: 1800, y: 300, width: 60, height: 40, flip: 'both' }, { type: 'markdown', x: 0, y: 500, content: '# One', name: 'One' }, { type: 'html', x: 500, y: 500, content: '<b>Two</b>', hidden: true },
    { type: 'line', from: { element: 'cloud', side: 'bottom' }, to: { element: 'round', side: 'top' } }, { type: 'arrow', from: { element: 'star' }, to: { x: 700, y: 700 }, arrows: 'both', dash: 'dashed' },
    { type: 'line', route: 'curve', from: { element: 'wave', side: 'left' }, to: { element: 'heart', side: 'bottom' }, bend: { x: 1500, y: 260 } }, { type: 'arrow', route: 'curve', from: { x: 0, y: 900 }, to: { x: 100, y: 900 } },
    { type: 'arrow', route: 'elbow', from: { element: 'cross', side: 'right' }, to: { element: 'round', side: 'right' }, arrows: 'start' }, { type: 'line', route: 'elbow', from: { x: 0, y: 950 }, to: { x: 100, y: 1000 } }
  ])
  const all = await read(app, { limit: 500 }), first = await stored(app, 'first')
  // What only describes an element. A line's box follows from its ends.
  const drop = ['id', 'z', 'folder', 'contents', 'content_characters', 'image_type', 'image_bytes', 'text_needs_height'], box = ['x', 'y', 'width', 'height']
  const fields = (e: Record<string, unknown>) => Object.fromEntries(Object.entries(e).filter(([k]) => !drop.includes(k) && !((e.type === 'line' || e.type === 'arrow') && box.includes(k))))
  expect(new Set(all.map((e: { type: string }) => e.type)).size).toBe(SHAPES.length + 10)

  // Writing back what was read changes nothing at all.
  const same = await app.call('update_elements', { updates: all.map((e: { id: string }) => { const { type: _, ...f } = fields(e as never); return { ids: [e.id], ...f, ...((e as { locked?: boolean }).locked ? { locked: false } : {}) } }) })
  expect(same.changed.map((e: { type: string }) => e.type)).toEqual(['rectangle'])
  await undo(app)

  await app.call('create_document', { kind: 'board' })
  const ids = await draw(app, all.map((e: { id: string }) => ({ ...fields(e as never), ref: e.id }))), second = await stored(app, 'second')
  const again = JSON.parse(JSON.stringify(await read(app, { limit: 500 })))
  const mapped = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/[0-9a-f]{12}/g, (id) => ids[id] ?? id))
  close(mapped(all), again)
  // The files agree as well, so nothing that reading leaves out was lost.
  close(mapped(first).map((e: object) => ({ ...e, title: undefined })), second.map((e: object) => ({ ...e, title: undefined })))
})

test('sizes new shapes for their text and mirrors them', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const text = 'A sentence that needs quite a few lines to fit into a shape of the usual width'
  const { created } = await app.call('create_elements', { elements: [...SHAPES, 'sticky'].map((type, i) => ({ type, text, x: i * 200, y: 0 })) })
  for (const e of created) { expect(e, e.type).not.toHaveProperty('text_needs_height'); expect(e.height, e.type).toBeGreaterThan(100) }
  await app.call('set_board', { fit: [] })
  // The words sit in the part of the shape that is free for them.
  for (const type of ['cylinder', 'speech-bubble', 'right-triangle']) {
    const { id, height } = created.find((e: { type: string }) => e.type === type), box = (await page.locator(`[data-element="${id}"]`).evaluate((el) => { const t = el.querySelector('text')!.getBBox(); return { y: t.y, bottom: t.y + t.height } }))
    expect(box.y, type).toBeGreaterThan(type === 'cylinder' ? 20 : type === 'right-triangle' ? height * 0.4 : 0)
    expect(box.bottom, type).toBeLessThan(type === 'speech-bubble' ? height * 0.78 : height)
  }
  const { p, i, r } = await draw(app, [{ type: 'parallelogram', ref: 'p', x: 0, y: 900 }, { type: 'image', ref: 'i', src: PIXEL, x: 300, y: 900 }, { type: 'rectangle', ref: 'r', x: 600, y: 900 }])
  await app.call('update_elements', { updates: [{ ids: [p, i, r], flip: 'horizontal' }] })
  const els = await stored(app, 'flipped'), by = (id: string) => els.find((e: { id: string }) => e.id === id)
  expect([by(p).flipX, by(i).flipX, by(p).flipY]).toEqual([true, true, undefined])
  // A rectangle is its own mirror image, so the board keeps no mark, as after Flip in the menu.
  expect(by(r)).not.toHaveProperty('flipX')
  await app.call('update_elements', { updates: [{ ids: [p], flip: 'none' }] })
  expect((await one(app, p)).flip).toBe('none')
  await undo(app, { steps: 2 })
  expect((await one(app, i)).flip).toBe('none')
})

test('routes lines, bends them, and keeps connectors attached', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { a, b, c, e, s } = await draw(app, [
    { type: 'rectangle', ref: 'a', x: 0, y: 0, width: 100, height: 100 }, { type: 'cylinder', ref: 'b', x: 400, y: 300, width: 100, height: 100 },
    { type: 'line', ref: 'c', route: 'curve', from: { element: 'a', side: 'right' }, to: { element: 'b', side: 'left' } }, { type: 'arrow', ref: 'e', route: 'elbow', from: { element: 'a', side: 'right' }, to: { element: 'b', side: 'left' } },
    { type: 'line', ref: 's', from: { x: 0, y: 600 }, to: { x: 200, y: 600 } }
  ])
  const raw = async (id: string) => (await stored(app, 'routes')).find((x: { id: string }) => x.id === id)
  expect(await raw(c)).toMatchObject({ route: 'curve', bend: { x: 0, y: -0.25 }, startArrow: false, endArrow: false })
  expect(await raw(e)).toMatchObject({ route: 'elbow', endArrow: true, via: [{ x: 250, y: 50 }, { x: 250, y: 350 }] })

  // The middle goes where it is told, and the box is that of the curve.
  await app.call('update_elements', { updates: [{ ids: [s], bend: { x: 100, y: 500 } }] })
  expect(await one(app, s)).toMatchObject({ type: 'line', route: 'curve', bend: { x: 100, y: 500 }, x: 0, y: 500, width: 200, height: 100 })
  expect(await app.call('update_elements', { updates: [{ ids: [s], bend: { x: 100, y: 500 }, route: 'curve' }] })).toMatchObject({ count: 0 })
  await app.call('update_elements', { updates: [{ ids: [s], to: { x: 400, y: 600 } }] })
  expect((await one(app, s)).bend).toEqual({ x: 200, y: 400 })

  // Moving, or updating the target and the line at once, never loosens an end.
  await app.call('transform_elements', { ids: [b], dx: -900 })
  const moved = await raw(e), pts = [moved.a, ...moved.via, moved.b]
  expect(moved).toMatchObject({ aBind: { id: a }, bBind: { id: b }, b: { x: -500, y: 350 } })
  expect(pts.every((p: { x: number; y: number }, i: number) => !i || p.x === pts[i - 1].x || p.y === pts[i - 1].y)).toBe(true)
  expect(moved.via[0].x).toBeGreaterThan(100)
  await app.call('update_elements', { updates: [{ ids: [b], x: 0, y: 500 }, { ids: [c], route: 'elbow', to: { element: b, side: 'right' } }, { ids: [e], bend: { x: 300, y: 300 }, route: 'curve' }] })
  expect(await one(app, c)).toMatchObject({ route: 'elbow', from: { element: a, side: 'right' }, to: { element: b, side: 'right', x: 100, y: 550 } })
  expect(await one(app, e)).toMatchObject({ route: 'curve', bend: { x: 300, y: 300 }, to: { element: b, side: 'left', x: 0, y: 550 } })
  expect(await one(app, c)).not.toHaveProperty('bend')
  await app.call('update_elements', { updates: [{ ids: [c, e], route: 'straight' }] })
  expect(await raw(c)).not.toHaveProperty('via')
  expect(await one(app, e)).toMatchObject({ route: 'straight', from: { element: a }, to: { element: b } })
  await undo(app)
  expect(await one(app, e)).toMatchObject({ route: 'curve', bend: { x: 300, y: 300 } })
  // Create, bend, move an end, move the target, and one update of three elements.
  expect(await steps(app)).toBe(5)
})

test('draws and reshapes paths, and closes a drawing as the button does', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const { p, box, l, d } = await draw(app, [
    { type: 'path', ref: 'p', points: WAVE }, { type: 'rectangle', ref: 'box', x: 400, y: 0 }, { type: 'arrow', ref: 'l', from: { element: 'p', side: 'right' }, to: { element: 'box', side: 'left' } },
    { type: 'drawing', ref: 'd', points: [[0, 300], [50, 300]] }
  ])
  expect(await one(app, p)).toMatchObject({ closed: false, points: WAVE, x: 0, width: 200, dash: 'solid' })
  // The box is that of the curve, not of its control points, which are 180 apart.
  expect((await one(app, p)).height).toBe(135)
  await app.call('update_elements', { updates: [{ ids: [p], closed: true, fill: '#d8f3e3' }, { ids: [l, p, box], stroke_width: 0 }] })
  // Without an outline a closed path still shows its fill. A line would be gone, so it stays visible.
  expect(await one(app, p)).toMatchObject({ closed: true, fill: '#d8f3e3', stroke_width: 0 })
  expect(await one(app, l)).toMatchObject({ stroke_width: 0.5, from: { element: p } })
  await app.call('update_elements', { updates: [{ ids: [p], points: [[0, 0], { x: 100, y: 0, smooth: true }, [100, 100]] }] })
  const shaped = await one(app, p)
  expect(shaped.points[0]).toEqual({ x: 0, y: 0 })
  expect(shaped.points[1].in.x).toBeLessThan(100)
  expect(shaped.points[1].out.y).toBeGreaterThan(0)
  expect((await one(app, l)).from).toMatchObject({ element: p, side: 'right' })
  // Rotated, the points that did not change stay where they are on screen.
  await app.call('update_elements', { updates: [{ ids: [p], points: [[0, 0], [100, 0], [100, 100]] }, { ids: [p], rotation: 90 }] })
  expect((await one(app, p)).points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }])
  await app.call('update_elements', { updates: [{ ids: [p], points: [[0, 0], [100, 0], [100, 200]] }] })
  const at = await one(app, p)
  // The corner at 0,0 was turned to 100,0; the box now has another centre.
  expect([at.x + at.width / 2 + at.height / 2, at.y + at.height / 2 - at.width / 2]).toEqual([100, 0])
  await undo(app, { steps: 4 })
  expect(await one(app, p)).toMatchObject({ closed: false, points: WAVE })

  expect(await app.call('arrange_elements', { ids: [d], action: 'close_shape' })).toMatchObject({ done: false, not_closed: { ids: [d] } })
  await expect(app.call('update_elements', { updates: [{ ids: [d], closed: true }] })).rejects.toThrow('Use arrange_elements with close_shape')

  // A long stroke is thinned in a list and complete on its own.
  const { much } = await draw(app, [{ type: 'drawing', ref: 'much', points: Array.from({ length: 1200 }, (_, i) => [2000 + i, 300 + (i % 7)]) }])
  expect((await one(app, much)).points).toHaveLength(1200)
  expect((await read(app)).find((e: { id: string }) => e.id === much)).toMatchObject({ points_total: 1200, points: { length: 400 } })
  await undo(app)

  // The same stroke closed by a person and by a command.
  const stroke = Array.from({ length: 60 }, (_, i) => [Math.cos(i / 9.7) * 80 + (i > 40 ? 10 : 0), Math.sin(i / 9.7) * 60])
  const { mine, theirs } = await draw(app, ['mine', 'theirs'].map((ref) => ({ type: 'drawing', ref, points: stroke, stroke: '#d93a34' })))
  await app.call('set_board', { style: { fill: '#ead9ff' } })
  await app.call('select_elements', { ids: [theirs] })
  await page.getByRole('button', { name: 'Close shape' }).click()
  expect(await app.call('arrange_elements', { ids: [mine], action: 'close_shape' })).toMatchObject({ done: true, closed: { ids: [mine] } })
  const els = await stored(app, 'closed'), by = (id: string) => ({ ...els.find((e: { id: string }) => e.id === id), id: '' })
  expect(by(mine)).toMatchObject({ type: 'path', closed: true, fill: '#ead9ff', stroke: '#d93a34' })
  expect(by(mine)).toEqual(by(theirs))
  expect((await app.call('get_board')).selection.ids).toEqual([theirs])
  await undo(app)
  expect((await one(app, mine)).type).toBe('drawing')
})

test('mirrors, turns and matches sizes, one step each', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { a, b, l, other, fix } = await draw(app, [
    { type: 'block-arrow', ref: 'a', x: 0, y: 0, width: 100, height: 50, text: 'Go' }, { type: 'rectangle', ref: 'b', x: 200, y: 100, width: 60, height: 80, rotation: 10 },
    { type: 'arrow', ref: 'l', route: 'curve', from: { element: 'a', side: 'right' }, to: { element: 'b', side: 'left' } }, { type: 'sticky', ref: 'other', x: 1000, y: 0 }, { type: 'star', ref: 'fix', x: 400, y: 0, locked: true }
  ])
  await app.call('select_elements', { ids: [other] })
  const before = JSON.stringify(await read(app)), act = (action: string, ids = [a, b]) => app.call('arrange_elements', { ids, action })
  const bend = (await one(app, l)).bend, span = (await app.call('transform_elements', { ids: [a, b], dx: 0 })).bounds, across = (x: number) => 2 * (span.x + span.width / 2) - x
  expect(await act('flip_horizontal')).toMatchObject({ done: true, changed: { count: 3 } })
  expect(await one(app, a)).toMatchObject({ flip: 'horizontal', text: 'Go' })
  expect((await one(app, a)).x).toBeCloseTo(across(100), 1)
  expect(await one(app, b)).toMatchObject({ flip: 'none', rotation: 350 })
  // The connector is mirrored with them, onto the other sides.
  const line = await one(app, l)
  expect(line).toMatchObject({ from: { element: a, side: 'left' }, to: { element: b, side: 'right' } })
  expect(line.bend.x).toBeCloseTo(across(bend.x), 1)
  expect(line.bend.y).toBeCloseTo(bend.y, 1)
  await undo(app)
  expect(JSON.stringify(await read(app))).toBe(before)

  await act('flip_vertical')
  expect(await one(app, a)).toMatchObject({ flip: 'vertical' })
  await undo(app)
  await act('rotate_90')
  expect(await one(app, a)).toMatchObject({ rotation: 90, width: 100, height: 50 })
  expect(await one(app, b)).toMatchObject({ rotation: 100 })
  expect(await one(app, l)).toMatchObject({ from: { element: a, side: 'right' } })
  await undo(app)
  await app.call('update_elements', { updates: [{ ids: [b], rotation: 0 }] })
  await act('same_width')
  expect(await one(app, b)).toMatchObject({ x: 200, y: 100, width: 100, height: 80 })
  await act('same_height')
  expect(await one(app, a)).toMatchObject({ x: 0, y: 0, width: 100, height: 80 })
  expect(await act('same_height')).toMatchObject({ done: false })
  await expect(act('flip_horizontal', [fix])).rejects.toThrow('locked')
  expect(await one(app, fix)).toMatchObject({ x: 400 })
  expect((await app.call('get_board')).selection.ids).toEqual([other])
  expect(await steps(app)).toBe(4)

  // A frame turns with everything on it, and exports with it too.
  const { f, inside } = await draw(app, [{ type: 'frame', ref: 'f', x: 2000, y: 0, width: 400, height: 200 }, { type: 'sticky', ref: 'inside', x: 2000, y: 0, width: 100, height: 100, text: 'In here' }])
  await app.call('transform_elements', { ids: [f], rotate_by: 90 })
  expect(await one(app, inside)).toMatchObject({ x: 2200, y: -100, rotation: 90 })
  await app.call('export_document', { path: join(app.dir, 'frame.svg'), ids: [f] })
  expect(readFileSync(join(app.dir, 'frame.svg'), 'utf8')).toContain('In here')
  await app.call('take_picture', { ids: [f] })
  expect(app.converted.at(-1)!.svg).toContain('In here')
})

test('fits elements to new words like typing and the inspector do', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const long = 'words that go on for long enough to need more room than there is in it now, and then some more of them'
  const make = (ref: string) => [{ type: 'cylinder', ref: `${ref}c`, x: 0, y: 0 }, { type: 'text', ref: `${ref}t`, x: 300, y: 0, text: 'Some words', font_size: 20, text_align: 'center' }, { type: 'text', ref: `${ref}w`, x: 600, y: 0, width: 80, text: 'Some more words in a box' }]
  const { mc, mt, mw, tc, tt, tw } = await draw(app, [...make('m'), ...make('t')])
  await app.call('select_elements', { ids: [tc] })
  await page.getByTestId('canvas').press('Enter')
  await page.keyboard.insertText(long)
  await page.keyboard.press('Escape')
  for (const id of [tt, tw]) {
    await app.call('select_elements', { ids: [id] })
    await page.getByRole('textbox', { name: 'Text size' }).fill('31')
    await page.getByRole('textbox', { name: 'Text size' }).press('Enter')
    await page.getByRole('button', { name: 'Bold' }).click()
  }
  await app.call('update_elements', { updates: [{ ids: [mc], text: long }, { ids: [mt, mw], font_size: 31 }, { ids: [mt, mw], bold: true }] })
  const els = await stored(app, 'words'), by = (id: string) => ({ ...els.find((e: { id: string }) => e.id === id), id: '' })
  expect(by(mc).h).toBeGreaterThan(150)
  for (const [mine, theirs] of [[mc, tc], [mt, tt], [mw, tw]]) expect(by(mine)).toEqual(by(theirs))
  // A height the caller gives wins, and the reply says what the words would need.
  const { changed } = await app.call('update_elements', { updates: [{ ids: [mc], height: 60 }] })
  expect(changed[0]).toMatchObject({ height: 60, text_needs_height: expect.any(Number) })
})

test('reaches every tool, layer action and view of the interface', async ({ app, page }) => {
  const board = await app.call('create_document', { kind: 'board' })
  for (const tool of ['select', 'hand', 'frame', ...SHAPES, 'round-rect', 'line', 'arrow', 'curve', 'elbow', 'pen', 'drawing', 'eraser', 'text', 'sticky']) expect((await app.call('set_board', { tool })).tool).toBe(tool)
  await app.call('set_board', { tool: 'round-rect', style: { fill: '#ffd9d6', stroke: '#d93a34', stroke_width: 4, dash: 'dotted', opacity: 0.6 } })
  await app.drag(0, 0, 100, 80)
  const [r] = await read(app)
  expect(r).toMatchObject({ type: 'rectangle', radius: 24, fill: '#ffd9d6', stroke: '#d93a34', stroke_width: 4, dash: 'dotted', opacity: 0.6 })

  // Undo from a command leaves the path someone is drawing alone.
  await app.call('set_board', { tool: 'pen' })
  const o = await app.origin()
  for (const [x, y] of [[300, 0], [400, 0], [400, 100]]) await page.mouse.click(o.x + x, o.y + y)
  expect(await undo(app)).toMatchObject({ steps_done: 1 })
  expect(await read(app)).toHaveLength(0)
  await page.keyboard.press('Enter')
  expect(await read(app)).toMatchObject([{ type: 'path', points: [{}, {}, {}], fill: '#ffd9d6' }])

  const { a, b, c } = await draw(app, ['a', 'b', 'c'].map((ref, i) => ({ type: 'hexagon', ref, x: i * 200, y: 400, name: ref })))
  await app.call('edit_layers', { action: 'rename', ids: [a], name: ' ' })
  expect(await one(app, a)).not.toHaveProperty('name')
  await expect(page.getByRole('treeitem', { name: 'Hexagon' })).toBeVisible()
  const { folder } = await app.call('edit_layers', { action: 'group', ids: [a, b] }), { folder: outer } = await app.call('edit_layers', { action: 'group', ids: [folder, c] })
  await expect(app.call('edit_layers', { action: 'rename', ids: [folder], name: '' })).rejects.toThrow('name must not be empty for a folder')
  // One level at a time, like Ungroup for a selection.
  expect(await app.call('edit_layers', { action: 'ungroup', ids: [a, b, c] })).toEqual({ dissolved: [outer], ungrouped: { count: 2, ids: expect.arrayContaining([folder, c]) } })
  expect(await app.call('edit_layers', { action: 'ungroup', ids: [a] })).toMatchObject({ dissolved: [folder], ungrouped: { count: 2 } })
  await app.call('edit_layers', { action: 'group', ids: [a, b] })
  await app.call('edit_layers', { action: 'lock', ids: [a, b] })
  await expect(app.call('edit_layers', { action: 'ungroup', folder: (await one(app, a)).folder })).rejects.toThrow('locked')

  const { m } = await draw(app, [{ type: 'markdown', ref: 'm', content: '# Card' }])
  await app.call('set_board', { open_card: m })
  await app.call('show_document', { document: board.id, view: 'preview' })
  await expect(page.getByRole('dialog').locator('.document-panes')).toHaveClass(/preview/)
  await app.call('set_board', { open_card: null })
  await expect(app.call('update_elements', { updates: [{ ids: [m], name: '' }] })).rejects.toThrow('updates[0].name must not be empty for a card')
  for (const theme of ['dark', 'light', 'system']) {
    expect(await app.call('set_theme', { theme })).toEqual({ theme })
    expect((await app.call('get_status')).theme).toBe(theme)
    if (theme !== 'system') await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  }
  await app.call('export_document', { path: join(app.dir, 'board.html') })
  expect(readFileSync(join(app.dir, 'board.html'), 'utf8')).toContain('<!doctype html>')
})

test('never asks when a file changed on disk', async ({ app, page }) => {
  const path = join(app.dir, 'shared.md')
  writeFileSync(path, 'one')
  // The Rust core sends a fingerprint of the file with every read and write.
  await page.evaluate(() => {
    const { mcpOpenPath, mcpWritePath } = window.api, print = (s: string) => `v-${s}`
    window.api.mcpOpenPath = async (p) => { const f = await mcpOpenPath(p); return { ...f, version: print(f.content) } }
    window.api.mcpWritePath = async (p, data, overwrite) => ({ ...(await mcpWritePath(p, data, overwrite)), version: print(data as string) })
    window.api.save = () => Promise.reject(new Error('This would open a dialog.'))
  })
  const { id } = await app.call('open_document', { path })
  await app.call('edit_text', { text: 'two' })
  await app.call('save_document')
  await app.call('edit_text', { text: 'three' })
  expect(await app.call('save_document')).toMatchObject({ unsaved: false })
  writeFileSync(path, 'theirs')
  await app.call('edit_text', { text: 'four' })
  await expect(app.call('save_document')).rejects.toThrow('was changed by another program')
  await expect(app.call('close_document', { unsaved: 'save' })).rejects.toThrow('was changed by another program')
  expect(readFileSync(path, 'utf8')).toBe('theirs')
  expect((await app.call('get_status')).documents).toMatchObject([{ id, unsaved: true }])
  expect(await app.call('save_document', { overwrite: true })).toMatchObject({ unsaved: false })
  expect(readFileSync(path, 'utf8')).toBe('four')
  writeFileSync(path, 'newer')
  expect(await app.call('open_document', { path })).toMatchObject({ reloaded: true, unsaved: false })
  expect((await app.call('read_text')).text).toBe('newer')
})

test('pages through large boards and draws pictures of a part', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  for (let n = 0; n < 3; n++) await app.call('create_elements', { elements: Array.from({ length: 1000 }, (_, i) => ({ type: 'rectangle', x: (i % 50) * 100, y: n * 2000 + Math.floor(i / 50) * 100, width: 50, height: 50, text: `n${n * 1000 + i}` })) })
  const first = await app.call('read_elements')
  expect(first).toMatchObject({ total: 3000, next_offset: 100 })
  expect(first.elements).toHaveLength(100)
  const seen = new Set<string>()
  for (let offset: number | null = 0; offset !== null;) { const page: { elements: { id: string }[]; next_offset: number | null } = await app.call('read_elements', { offset, limit: 500 }); page.elements.forEach((e) => seen.add(e.id)); offset = page.next_offset }
  expect(seen.size).toBe(3000)
  expect((await app.call('read_elements', { search: 'N2999' })).elements).toMatchObject([{ text: 'n2999', z: 2999 }])
  const region = { x: 90, y: 90, width: 100, height: 100 }
  expect(await app.call('read_elements', { region })).toMatchObject({ total: 1 })
  expect(await app.call('take_picture', { region })).toEqual({ image: expect.stringMatching(/^iVBOR/) })
  const { svg } = app.converted.at(-1)!
  expect(svg).toContain('width="100" height="100" viewBox="0 0 100 100"')
  expect(svg).toContain('translate(10 10)')
  expect(svg.match(/<text/g)).toHaveLength(1)
  await app.call('export_document', { path: join(app.dir, 'part.svg'), ids: [first.elements[0].id] })
  expect(readFileSync(join(app.dir, 'part.svg'), 'utf8').match(/<text/g)).toHaveLength(1)
})

test('changes board settings and cards', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const { m } = await draw(app, [{ type: 'markdown', ref: 'm', x: 0, y: 0, content: '# Card\n\nold' }])
  await app.call('edit_text', { element: m, edits: [{ old: 'old', new: 'new' }] })
  await expect(page.locator('[data-kind=markdown]')).toContainText('new')
  expect(await app.call('read_text', { element: m })).toEqual({ text: '# Card\n\nnew', total_characters: 11, next_offset: null })
  await undo(app)
  expect((await app.call('read_text', { element: m })).text).toContain('old')
  const s = await app.call('set_board', { background: '#101010', tool: 'star', snap_to_grid: true, snap_to_objects: false, style: { fill: 'none', stroke_width: 5 }, open_card: m })
  expect(s).toMatchObject({ background: '#101010', tool: 'star', snap_to_grid: true, snap_to_objects: false, style: { fill: 'none', stroke_width: 5 }, open_card: m })
  await expect(page.getByRole('dialog')).toBeVisible()
  await app.call('set_board', { open_card: null, tool: 'select' })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await undo(app)
  expect(await app.call('get_board')).toMatchObject({ background: '#f6f7f9' })
  const { created } = await app.call('create_elements', { elements: [{ type: 'rectangle' }] })
  expect(await one(app, created[0].id)).toMatchObject({ fill: 'none', stroke_width: 5 })
  const { view } = await app.call('set_board', { camera: { x: 0, y: 0, zoom: 0.5 } })
  expect(view.x + view.width / 2).toBeCloseTo(0, 1)
  expect(view.zoom).toBe(0.5)
})

test('copes with failing saves, foreign line endings and a person working at the same time', async ({ app, page }) => {
  const path = join(app.dir, 'crlf.md')
  writeFileSync(path, 'one\r\ntwo\r\n')
  const { id } = await app.call('open_document', { path })
  await app.call('edit_text', { edits: [{ old: 'one\r\ntwo', new: '1\r\n2' }] })
  expect((await app.call('read_text')).text).toBe('1\n2\n')
  // The Rust core rejects with strings.
  await page.evaluate(() => { window.api.mcpWritePath = () => Promise.reject('The disk is full') })
  await expect(app.call('save_document')).rejects.toThrow('The disk is full')
  await expect(app.call('close_document', { unsaved: 'save' })).rejects.toThrow('The disk is full')
  expect((await app.call('get_status')).documents).toMatchObject([{ id, unsaved: true }])

  // Calls sent together all land, each as its own step.
  await Promise.all(['a', 'b', 'c'].map((v) => app.call('edit_text', { edits: [{ old: '2', new: `2${v}` }] })))
  expect((await app.call('read_text')).text).toMatch(/^1\n2[abc]{3}\n$/)
  await undo(app, { steps: 3 })
  expect((await app.call('read_text')).text).toBe('1\n2\n')

  // A command in the middle of a drag keeps both changes.
  await app.call('create_document', { kind: 'board' })
  await app.call('set_board', { camera: { x: 0, y: 0, zoom: 1 } })
  const { r } = await draw(app, [{ type: 'rectangle', ref: 'r', x: -50, y: -50, width: 100, height: 100 }])
  const box = (await page.locator('[data-element]').boundingBox())!, x = box.x + 50, y = box.y + 50
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y, { steps: 3 })
  await app.call('create_elements', { elements: [{ type: 'sticky', x: 2000, y: 2000 }] })
  await page.mouse.move(x + 100, y, { steps: 3 })
  await page.mouse.up()
  expect((await one(app, r)).x).toBe(50)
  expect((await app.call('get_board')).elements).toBe(2)

  // Someone typing in a text keeps their editor while a command changes something else.
  const { t } = await draw(app, [{ type: 'text', ref: 't', x: -50, y: 150, text: 'Note' }])
  await page.mouse.dblclick(x - 35, y + 163)
  await page.keyboard.type('Mine')
  await app.call('arrange_elements', { ids: [r], action: 'bring_to_front' })
  await app.call('transform_elements', { ids: [r], dy: -30 })
  await page.keyboard.type(' too')
  expect((await one(app, t)).text).toBe('Mine too')
})

test('manages the library, and open tabs follow their files', async ({ app }) => {
  await expect(app.call('list_folder')).rejects.toThrow('The library is not available')
  await app.openLibrary(app.dir)
  await app.call('change_files', { action: 'create_folder', path: app.dir, name: 'docs' })
  const { entry } = await app.call('change_files', { action: 'create_file', path: app.dir, name: 'a.md' })
  expect(await app.call('list_folder')).toMatchObject({ total: 2, entries: [{ name: 'docs', kind: 'folder' }, { name: 'a.md', kind: 'markdown' }], next_offset: null })
  await app.call('open_document', { path: entry.path })
  await app.call('change_files', { action: 'rename', path: entry.path, name: 'b.md' })
  await app.call('change_files', { action: 'move', path: join(app.dir, 'b.md'), to: join(app.dir, 'docs') })
  await app.call('change_files', { action: 'rename', path: join(app.dir, 'docs'), name: 'notes' })
  const path = join(app.dir, 'notes', 'b.md')
  expect(await app.call('get_status')).toMatchObject({ documents: [{ name: 'b.md', path }], library: { path: app.dir } })
  await app.call('edit_text', { text: 'kept' })
  await app.call('save_document')
  expect(readFileSync(path, 'utf8')).toBe('kept')
  mkdirSync(join(app.dir, 'notes2'))
  await app.call('change_files', { action: 'trash', path: join(app.dir, 'notes2') })
  expect(existsSync(join(app.dir, 'notes2'))).toBe(false)
  await expect(app.call('change_files', { action: 'move', path })).rejects.toThrow('to is required')
  await expect(app.call('change_files', { action: 'trash', path, name: 'x' })).rejects.toThrow('name does not apply')
  expect(await app.call('change_files', { action: 'reveal', path })).toEqual({ revealed: path })
  expect(app.revealed).toEqual([path])
  expect(await app.call('set_panels', { files: false, layers: false })).toEqual({ files: false, layers: false, properties: true })
  await expect(app.page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
  expect(await app.call('set_panels', { files: true, layers: true })).toEqual({ files: true, layers: true, properties: true })
  expect(await app.call('get_status')).toMatchObject({ panels: { files: true } })
})

test('curves paths and shapes, and draws with a curved pen', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { r, p } = await draw(app, [
    { type: 'rectangle', ref: 'r', x: 0, y: 0, width: 200, height: 100, text: 'Hi' },
    { type: 'path', ref: 'p', points: [[300, 0], [400, 100], [500, 0], [600, 100]] }
  ])
  expect(await app.call('arrange_elements', { ids: [p], action: 'curve_path' })).toMatchObject({ done: true, changed: { ids: [p] } })
  expect((await one(app, p)).points.slice(1, 3).every((q: { in?: unknown; out?: unknown }) => q.in && q.out)).toBe(true)
  await app.call('arrange_elements', { ids: [p], action: 'straighten_path' })
  expect((await one(app, p)).points).toEqual([[300, 0], [400, 100], [500, 0], [600, 100]].map(([x, y]) => ({ x, y })))
  expect(await app.call('arrange_elements', { ids: [r], action: 'shape_to_path' })).toMatchObject({ done: true })
  expect(await one(app, r)).toMatchObject({ type: 'path', closed: true, points: { length: 4 } })
  expect((await read(app)).filter((e: { type: string }) => e.type === 'text')).toMatchObject([{ text: 'Hi' }])
  expect(await app.call('set_board', { tool: 'pen', pen_curved: true })).toMatchObject({ tool: 'pen', pen_curved: true })
})
