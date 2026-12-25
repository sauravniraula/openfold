import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Harness } from './harness'

/** Creates elements and returns their ids by ref. */
async function draw(app: Harness, elements: object[], more: object = {}) {
  const { created } = await app.call('create_elements', { elements, ...more })
  return Object.fromEntries(created.map((e: { ref: string; id: string }) => [e.ref, e.id])) as Record<string, string>
}
const full = async (app: Harness, id: string) => (await app.call('read_elements', { ids: [id], detail: 'full' })).elements[0]
const box = (ref: string, x: number, more: object = {}) => ({ type: 'rectangle', ref, x, y: 0, width: 100, height: 60, ...more })
const names = (r: { pages: { name: string }[] }) => r.pages.map((p) => p.name)
/** What the person has in front of them. */
async function seen(app: Harness) {
  const { page, selection, view, elements } = await app.call('get_board')
  return { page, selection, view, elements, shown: await app.page.locator('section:not([hidden]) [data-element]').evaluateAll((all) => all.map((e) => e.getAttribute('data-element')).sort()), world: await app.page.locator('section:not([hidden]) .world').getAttribute('style') }
}

test('pages are added, named, copied, ordered, shown and deleted', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { a } = await draw(app, [box('a', 0)])
  const [first] = (await app.call('get_board')).pages
  expect(first).toEqual({ id: 'page-1', name: 'Page 1', elements: 1, open: true })
  const flows = await app.call('edit_pages', { action: 'add', name: 'Flows' })
  expect(flows.pages).toEqual([first, { id: flows.page, name: 'Flows', elements: 0 }])
  await app.call('edit_pages', { action: 'rename', page: 'page-1', name: 'Cover' })
  const copy = await app.call('edit_pages', { action: 'duplicate', page: 'cover', name: 'Cover B' })
  expect(names(copy)).toEqual(['Cover', 'Cover B', 'Flows'])
  expect(copy.pages[1]).toEqual({ id: copy.page, name: 'Cover B', elements: 1 })
  // Copying and naming the copy is one step.
  expect((await app.call('undo_redo', { action: 'undo' })).steps_done).toBe(1)
  expect(names(await app.call('get_board'))).toEqual(['Cover', 'Flows'])
  await app.call('undo_redo', { action: 'redo' })
  expect(names(await app.call('edit_pages', { action: 'move', page: 'Flows', position: 1 }))).toEqual(['Flows', 'Cover', 'Cover B'])
  // None of this took the person away from their page.
  expect(await app.call('get_status')).toMatchObject({ documents: [{ elements: 2, pages: 3, page: { id: 'page-1', name: 'Cover' } }] })

  expect(await app.call('edit_pages', { action: 'show', page: flows.page })).toMatchObject({ page: flows.page, pages: [{ open: true }, {}, {}] })
  await expect(app.page.locator('section:not([hidden]) [data-element]')).toHaveCount(0)
  expect(await app.call('edit_pages', { action: 'delete', page: 'Flows' })).toMatchObject({ deleted: flows.page, pages: [{ name: 'Cover', open: true }, { name: 'Cover B' }] })
  await expect(app.page.locator(`[data-element="${a}"]`)).toBeAttached()
  await app.call('edit_pages', { action: 'delete', page: 'Cover B' })
  await expect(app.call('edit_pages', { action: 'delete', page: 'Cover' })).rejects.toThrow('the only page')

  // Saved and opened again, pages keep their ids and order.
  await app.call('undo_redo', { action: 'undo' })
  const { pages } = await app.call('get_board'), path = join(app.dir, 'pages.board')
  await app.call('save_document', { path })
  await app.call('close_document')
  await app.call('open_document', { path })
  expect((await app.call('get_board')).pages).toEqual(pages)
})

test('works on a page that is not on screen and leaves the person where they are', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  const { a, f } = await draw(app, [box('a', 0, { width: 120 }), { type: 'frame', ref: 'f', x: 400, y: 0, width: 300, height: 300 }])
  const { page: other } = await app.call('edit_pages', { action: 'add', name: 'Other' })
  await app.call('set_board', { camera: { x: 50, y: 40, zoom: 1.5 } })
  await app.call('select_elements', { ids: [a] })
  const before = await seen(app)
  expect(before.shown).toEqual([a, f].sort())

  const { b, c, m } = await draw(app, [box('b', 0, { fill: '#123456' }), box('c', 300), { type: 'markdown', ref: 'm', x: 0, y: 200, content: '# Card' }], { page: 'Other' })
  // The ids alone say which page.
  expect(await app.call('read_elements', { ids: [b] })).toMatchObject({ page: other, total: 1 })
  expect((await app.call('read_elements')).total).toBe(2)
  expect((await app.call('read_elements', { page: other, search: 'card' })).elements).toMatchObject([{ id: m }])
  const { ab } = await draw(app, [{ type: 'arrow', ref: 'ab', from: { element: b }, to: { element: c } }])
  expect((await app.call('read_elements', { ids: [ab] })).page).toBe(other)
  await app.call('update_elements', { updates: [{ ids: [b], text: 'Hi' }] })
  await app.call('transform_elements', { ids: [b], dy: 100 })
  await app.call('arrange_elements', { ids: [b, c], action: 'align_top' })
  const { folder } = await app.call('edit_layers', { action: 'group', ids: [b, c], name: 'Pair' })
  expect((await app.call('read_elements', { folder })).total).toBe(2)
  await app.call('edit_text', { element: m, edits: [{ old: 'Card', new: 'Changed' }] })
  expect((await app.call('read_text', { element: m })).text).toBe('# Changed')
  const svg = await app.call('add_svg', { page: 'Other', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>' })
  await app.call('delete_elements', { ids: [svg.folder] })
  await app.call('set_board', { page: 'Other', background: '#101010', camera: { x: 900, y: 900, zoom: 0.5 } })
  await app.call('take_picture', { page: 'Other' })
  expect(app.converted.at(-1)!.svg).toContain('#123456')
  const out = join(app.dir, 'other.svg')
  await app.call('export_document', { path: out, ids: [folder] })
  expect(readFileSync(out, 'utf8')).toContain('#123456')
  expect(await app.call('get_board', { page: 'Other' })).toMatchObject({ page: other, elements: 4, background: '#101010', selection: { count: 0 }, view: { zoom: 0.5 }, folders: [{ id: folder, elements: 2 }] })
  expect(await seen(app)).toEqual(before)
  await expect(page.locator(`[data-element="${b}"]`)).toHaveCount(0)

  // Copies and moves between pages.
  const { created } = await app.call('duplicate_elements', { ids: [a], to_page: 'Other' })
  expect(created[0]).toMatchObject({ x: 0, y: 0 })
  expect((await app.call('read_elements', { ids: [created[0].id] })).page).toBe(other)
  expect(await seen(app)).toEqual(before)
  expect(await app.call('edit_pages', { action: 'move_elements', page: 'Page 1', ids: [folder] })).toMatchObject({ moved: { count: 2 }, pages: [{ elements: 4 }, { elements: 3 }] })
  await expect(page.locator(`[data-element="${b}"]`)).toBeAttached()
  expect(await app.call('undo_redo', { action: 'undo' })).toMatchObject({ steps_done: 1 })
  // Undoing what happened elsewhere does not take the person there either.
  expect(await app.call('undo_redo', { action: 'undo' })).toMatchObject({ changed_pages: [other] })
  expect(await seen(app)).toEqual(before)

  // The camera that was set is the one the page opens with.
  await app.call('edit_pages', { action: 'show', page: 'Other' })
  const { view } = await app.call('get_board')
  expect(view.zoom).toBe(0.5)
  expect(view.x + view.width / 2).toBeCloseTo(900, 0)
})

test('a page that an AI app filled is fitted to the window when the person first opens it', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  await draw(app, [box('a', 0)])
  await app.call('edit_pages', { action: 'add', name: 'Far' })
  const { b } = await draw(app, [box('b', 50_000)], { page: 'Far' })
  await app.call('get_board', { page: 'Far' })
  await app.call('edit_pages', { action: 'show', page: 'Far' })
  await expect(app.page.locator(`[data-element="${b}"]`)).toBeInViewport()
})

test('a command for another page in the middle of a drag disturbs neither', async ({ app, page }) => {
  await app.call('create_document', { kind: 'board' })
  await app.call('set_board', { camera: { x: 0, y: 0, zoom: 1 } })
  const { r } = await draw(app, [{ type: 'rectangle', ref: 'r', x: -50, y: -50, width: 100, height: 100 }])
  const { page: other } = await app.call('edit_pages', { action: 'add' })
  const at = (await page.locator(`[data-element="${r}"]`).boundingBox())!, x = at.x + 50, y = at.y + 50
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y, { steps: 3 })
  const { n } = await draw(app, [box('n', 0)], { page: other })
  await app.call('update_elements', { updates: [{ ids: [n], fill: '#ff0000' }] })
  await page.mouse.move(x + 100, y, { steps: 3 })
  await page.mouse.up()
  expect((await full(app, r)).x).toBe(50)
  expect((await full(app, n)).fill).toBe('#ff0000')
})

test('says which page is meant, or why it cannot be', async ({ app }) => {
  const { id: note } = await app.call('create_document', { kind: 'markdown', text: 'x' })
  await app.call('create_document', { kind: 'board' })
  const { a } = await draw(app, [box('a', 0)])
  const { page: other } = await app.call('edit_pages', { action: 'add', name: 'Other' })
  const { b, m } = await draw(app, [box('b', 0), { type: 'markdown', ref: 'm', content: 'x' }], { page: other })
  const twin = await app.call('edit_pages', { action: 'add', name: 'other' })
  const bad: [string, object, string][] = [
    ['get_board', { page: 'Nope' }, `page: this board has no page "Nope". It has: Page 1 (page-1),`],
    ['get_board', { page: 'Other' }, `page: 2 pages are named "Other". Give the id of one:`],
    ['read_elements', { ids: [a, b] }, 'These ids are on different pages'],
    ['update_elements', { page: 'Page 1', updates: [{ ids: [b], x: 5 }] }, `updates[0].ids: "${b}" is on page Other (${other}), not on Page 1 (page-1)`],
    ['delete_elements', { page: twin.page, ids: [a] }, `ids: "${a}" is on page Page 1 (page-1)`],
    ['delete_elements', { ids: ['ghost'] }, 'nothing on this board has the id "ghost"'],
    ['select_elements', { ids: [b] }, `ids: page Other (${other}) is not on screen. Use edit_pages with action show first`],
    ['set_board', { open_card: m }, 'open_card: page Other'],
    ['read_text', { document: note, page: 'Other' }, 'page only applies to boards'],
    ['take_picture', { document: note, page: 'Other' }, 'page only applies to boards'],
    ['take_picture', { page: twin.page }, 'This page has nothing visible to draw'],
    ['edit_pages', { action: 'rename', page: other }, 'name is required for action rename'],
    ['edit_pages', { action: 'show', page: other, name: 'x' }, 'name does not apply to action show'],
    ['edit_pages', { action: 'move_elements', page: other, ids: [b] }, 'on that page already'],
    ['edit_pages', { action: 'move', page: other, position: 0 }, 'position must be from 1']
  ]
  for (const [name, args, message] of bad) await expect(app.call(name, args), `${name} ${JSON.stringify(args)}`).rejects.toThrow(message)
  expect((await app.call('get_board')).pages.map((p: { elements: number }) => p.elements)).toEqual([1, 2, 0])
})

test('instances follow a main component on another page', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { f } = await draw(app, [{ type: 'frame', ref: 'f', name: 'Button', x: 0, y: 0, width: 120, height: 40, layout: { direction: 'horizontal' } }, { type: 'text', ref: 't', in_frame: 'f', text: 'Go' }])
  const { component } = await app.call('arrange_elements', { ids: [f], action: 'create_component' })
  await app.call('edit_pages', { action: 'add', name: 'Screens' })
  const { created } = await app.call('duplicate_elements', { ids: [component], to_page: 'Screens' }), copy = created[0].id
  const { folders: [folder] } = await app.call('get_board', { page: 'Screens' })
  expect(folder).toMatchObject({ instance_of: component })
  await app.call('update_elements', { updates: [{ ids: [f], fill: '#ffcc00' }] })
  expect(await full(app, copy)).toMatchObject({ fill: '#ffcc00' })
  // It has a width of its own like one next to its main component.
  await app.call('transform_elements', { ids: [folder.id], width: 300 })
  expect(await full(app, copy)).toMatchObject({ width: 300, overrides: ['width'] })
  await expect(app.call('arrange_elements', { ids: [folder.id], action: 'switch_variant', variant: 'Hover' })).rejects.toThrow('has no variants')
})

test('sizes and fonts are named, followed on every page and let go', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  expect(await app.call('change_variables', { kind: 'size', set: [{ name: 'Space / Medium', value: 12 }, { name: 'Column', value: 240 }] })).toEqual({ changed: 0, sizes: [{ name: 'Space / Medium', value: 12, uses: 0 }, { name: 'Column', value: 240, uses: 0 }] })
  await app.call('change_variables', { kind: 'font', set: [{ name: 'Heading', font: 'georgia' }] })
  const { f, r, t } = await draw(app, [
    { type: 'frame', ref: 'f', x: 0, y: 0, width: '$column', height: 200, layout: { gap: '$Space/Medium', padding: '$Space / Medium' } },
    { type: 'rectangle', ref: 'r', x: 400, y: 0, width: '$Column', height: 80, radius: '$Space / Medium', stroke_width: '$Space / Medium' },
    { type: 'text', ref: 't', x: 400, y: 200, text: 'Title', font: '$Heading', font_size: '$Space / Medium' }
  ])
  await app.call('edit_pages', { action: 'add', name: 'More' })
  const { o } = await draw(app, [box('o', 0, { width: '$Column' })], { page: 'More' })
  expect(await full(app, f)).toMatchObject({ width: '$Column', height: 200, layout: { gap: '$Space / Medium', padding: '$Space / Medium' } })
  expect(await full(app, r)).toMatchObject({ width: '$Column', radius: '$Space / Medium', stroke_width: '$Space / Medium' })
  expect(await full(app, t)).toMatchObject({ font: '$Heading', font_size: '$Space / Medium' })
  // Where things are is given in numbers.
  expect((await app.call('read_elements', { ids: [r] })).elements[0].width).toBe(240)
  // Writing back what was read changes nothing.
  const { width, radius } = await full(app, r), { layout } = await full(app, f)
  expect((await app.call('update_elements', { updates: [{ ids: [r], width, radius }, { ids: [f], layout }] })).count).toBe(0)

  expect(await app.call('change_variables', { kind: 'size', set: [{ name: 'column', value: 300, new_name: 'Layout / Column' }] })).toMatchObject({ changed: 3, sizes: [{ uses: 3 }, { name: 'Layout / Column', value: 300, uses: 3 }] })
  expect((await app.call('read_elements', { ids: [o] })).elements[0]).toMatchObject({ width: 300, height: 60 })
  await app.call('change_variables', { kind: 'font', set: [{ name: 'Heading', font: '' }] })
  expect((await app.call('get_board')).fonts).toEqual([{ name: 'Heading', font: '', uses: 1 }])
  await app.call('undo_redo', { action: 'undo', steps: 2 })
  expect((await app.call('read_elements', { ids: [o] })).elements[0].width).toBe(240)
  expect((await app.call('get_board')).sizes[1]).toEqual({ name: 'Column', value: 240, uses: 3 })

  // Any plain value ends it, also the same one.
  await app.call('update_elements', { updates: [{ ids: [r], width: 240, stroke_width: 3 }, { ids: [t], font: 'Georgia' }, { ids: [f], layout: { padding: [1, 2, 3, 4] } }] })
  expect(await full(app, r)).toMatchObject({ width: 240, stroke_width: 3, radius: '$Space / Medium' })
  expect((await full(app, t)).font).toBe('Georgia')
  expect((await full(app, f)).layout).toMatchObject({ gap: '$Space / Medium', padding: [1, 2, 3, 4] })
  expect(await app.call('change_variables', { kind: 'size', remove: ['Column'] })).toMatchObject({ sizes: [{ name: 'Space / Medium' }] })
  expect(await full(app, f)).toMatchObject({ width: 240 })
  // The default style takes the value a name has now.
  expect((await app.call('set_board', { style: { stroke_width: '$Space / Medium' } })).style.stroke_width).toBe(12)
})

test('refuses variables that are not there or do not fit', async ({ app }) => {
  await app.call('create_document', { kind: 'board' })
  const { r, t } = await draw(app, [box('r', 0), { type: 'text', ref: 't', text: 'Hi' }])
  await expect(app.call('update_elements', { updates: [{ ids: [r], width: '$Wide' }] })).rejects.toThrow('updates[0].width: this board has no size named "Wide". change_variables adds one.')
  await app.call('change_variables', { kind: 'size', set: [{ name: 'Space / Medium', value: 0.2 }, { name: 'Tall', value: 90 }] })
  const update = (fields: object) => ['update_elements', { updates: [fields] }] as [string, object], change = (args: object) => ['change_variables', { kind: 'size', ...args }] as [string, object]
  const bad: [[string, object], string][] = [
    [update({ ids: [r], radius: '$Medium' }), 'updates[0].radius: this board has no size named "Medium". Close to it: Space / Medium.'],
    [update({ ids: [r], height: '$Nope' }), 'It has: Space / Medium, Tall.'],
    [update({ ids: [r], height: 'tall' }), 'updates[0].height cannot be "tall"'],
    [update({ ids: [r], font: '$Nope' }), 'updates[0].font: this board has no font named "Nope"'],
    [update({ ids: [t], height: '$Tall' }), 'updates[0].height: this element cannot have exactly 90 here'],
    [change({}), 'Give set, remove, or both'],
    [change({ set: [{ name: 'New' }] }), 'set[0].value is required for the new size "New"'],
    [change({ set: [{ name: 'New', light: '#000000' }] }), 'set[0].light does not apply to kind size, which has value'],
    [change({ set: [{ name: 'Tall', new_name: 'space/medium' }] }), 'there already is a size named "Space / Medium"'],
    [change({ set: [{ name: 'Tall', value: -1 }] }), 'set[0].value must be from 0'],
    [change({ remove: ['Taller'] }), 'remove[0]: there is no size named "Taller". Close to it: Tall.'],
    [['change_variables', { kind: 'font', set: [{ name: 'Body', font: 'Comic Nope' }] }], 'set[0].font: "Comic Nope" is not available']
  ]
  for (const [[name, args], message] of bad) await expect(app.call(name, args), JSON.stringify(args)).rejects.toThrow(message)
  expect((await app.call('get_board')).sizes).toEqual([{ name: 'Space / Medium', value: 0.2, uses: 0 }, { name: 'Tall', value: 90, uses: 0 }])
})
