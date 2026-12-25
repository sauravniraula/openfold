// Drives the real app on macOS: node --test tests/native/*.test.mjs
// Build first with `npx tauri build --debug --no-bundle`. The window stays off the screen.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { App, BINARY, scratch, sleep, until } from './app.mjs'

const BOARD = JSON.stringify({ type: 'canvas-board', version: 1, background: '#ffffff', groups: [], elements: [] })
const NAME = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).productName
const loginItem = (home) => join(home, `Library/LaunchAgents/${NAME}.plist`)

/** Starts the app for one test and always stops it. */
const native = (name, options, body) => test(name, { timeout: 240_000 }, async () => {
  const dir = scratch()
  const app = await App.start(typeof options === 'function' ? options(dir) : options)
  try { await body(app, dir) } finally { await app.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(app.data, { recursive: true, force: true }) }
})
const tabs = (app, want) => until(`tabs ${want}`, async () => JSON.stringify(await app.tabs()) === JSON.stringify(want)).catch(async (e) => { throw new Error(`${e.message}, found ${JSON.stringify(await app.tabs())}`) })
const toast = (app, words) => until(`the message "${words}"`, async () => (await app.eval('document.querySelector(".toast")?.textContent ?? ""')).includes(words))
const put = (dir, name, data) => { const p = join(dir, name); writeFileSync(p, data); return p }
const read = (p) => readFileSync(p, 'utf8')
const select = (app, i) => app.eval(`document.querySelectorAll('[role=tab]')[${i}].click()`)

native('starts with working styles, previews and window buttons', (dir) => {
  mkdirSync(join(dir, 'site'))
  put(join(dir, 'site'), 'look.css', 'h1 { color: rgb(1, 2, 3) }')
  return { args: ['site/page.html'], cwd: (put(join(dir, 'site'), 'page.html', `<link rel="stylesheet" href="look.css"><h1>Hi</h1><script>
    let api = 'blocked'; try { api = typeof parent.api } catch {}
    addEventListener('load', () => parent.postMessage({ probe: [typeof window.__TAURI_INTERNALS__, origin, api, getComputedStyle(document.querySelector('h1')).color] }, '*'))
  </script>`), dir) }
}, async (app) => {
  await tabs(app, ['page.html'])
  await app.eval(`window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); addEventListener('message', (e) => { if (e.data?.probe) window.__probe = e.data.probe })`)
  await app.eval(`(() => { const f = document.querySelector('iframe'); f.src = f.src + '&again' })()`)
  // The page runs on its own origin, sees no app API, and still finds the files beside it.
  assert.deepEqual(await until('the preview', () => app.eval('window.__probe')), ['undefined', 'null', 'blocked', 'rgb(1, 2, 3)'])
  assert.equal(await app.eval(`getComputedStyle(document.querySelector('.cm-editor')).display`), 'flex')
  assert.equal(await app.eval('getComputedStyle(document.querySelector(".app")).webkitUserSelect'), 'none')
  const [close, zoom] = (await app.info()).buttons
  const [first, bar] = await app.eval(`[document.querySelector('[role=tablist]').getBoundingClientRect().left, document.querySelector('.tabs').offsetHeight]`)
  assert.ok(zoom[0] + zoom[2] < first, 'tabs start right of the window buttons')
  assert.equal(close[1] + close[3] / 2, bar / 2, 'window buttons sit in the middle of the tab bar')
  assert.deepEqual(await app.eval('window.__csp'), [])

  // Reloading would drop every open document.
  await app.eval('void (window.__same = true)'); await app.eval('location.reload()'); await sleep(1500)
  assert.equal(await app.eval('window.__same'), true)
})

native('shortcuts and menu items run once, in the right place', {}, async (app) => {
  await app.menu('New Canvas')
  await tabs(app, ['Untitled canvas.board'])
  const count = () => app.eval(`document.querySelectorAll('[data-element]').length`)
  for (const x of [150, 320, 490]) {
    const n = await count()
    await app.run(`
      document.querySelector('[role=toolbar] [aria-label^="Rectangle"], [role=toolbar] [title^="Rectangle"]').click()
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), c = document.querySelector('[data-testid=canvas]'), r = c.getBoundingClientRect()
      const at = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, isPrimary: true }))
      await wait(100); at('pointerdown', ${x}, 200); await wait(50); at('pointermove', ${x + 40}, 240); await wait(50); at('pointermove', ${x + 90}, 270); await wait(50); at('pointerup', ${x + 90}, 270)`)
    await until('the shape', async () => (await count()) === n + 1)
  }
  // Waits for the step, then long enough that a second one would show.
  const after = async (n, why) => { await until(why, async () => (await count()) === n); await sleep(700); assert.equal(await count(), n, why) }
  await app.eval(`window.__keys = 0; addEventListener('keydown', (e) => { if (e.metaKey) window.__keys++ }, true)`)
  await app.key('z', 6, { cmd: true }); await after(2, 'Cmd+Z undoes one step')
  await app.key('Z', 6, { cmd: true, shift: true }); await after(3, 'Cmd+Shift+Z redoes one step')
  assert.equal(await app.eval('window.__keys'), 2, 'the page saw the keys, as well as the menu')
  await app.menu('Undo'); await after(2, 'Undo in the menu')
  await app.menu('Redo'); await after(3, 'Redo in the menu')

  // Only checks that the items are enabled: the events themselves need the key window, and taking
  // the focus from whoever uses the computer is not worth it.
  await app.menu('Select All')
  for (const title of ['Copy', 'Cut', 'Paste']) assert.equal((await app.menu(title, true)).enabled, true, `${title} is enabled without a text selection`)

  await app.menu('New Markdown Document')
  await tabs(app, ['Untitled canvas.board*', 'Untitled note.md'])
  await app.type('one '); await sleep(900); await app.type('two ')
  const starts = async (s) => { await sleep(600); const t = await app.text(); assert.ok(t.startsWith(s), `${JSON.stringify(t.slice(0, 12))} starts with ${s}`) }
  await app.key('z', 6, { cmd: true }); await starts('one #')
  await app.key('Z', 6, { cmd: true, shift: true }); await starts('one two #')
  await app.menu('Undo'); await starts('one #')
  await app.menu('Redo'); await starts('one two #')
})

native('keeps documents in one folder of its own', {}, async (app) => {
  const library = join(app.data, NAME), rows = () => app.eval(`[...document.querySelectorAll('.workspace-row')].map((r) => r.getAttribute('aria-label'))`)
  const shows = (want) => until(`rows ${want}`, async () => JSON.stringify(await rows()) === JSON.stringify(want))
  assert.ok(existsSync(library), 'made at the first start')
  await app.menu('New Markdown Document'); await tabs(app, ['Untitled note.md']); await shows(['Untitled note.md'])
  await sleep(400); await app.type('kept '); await app.menu('Save'); await tabs(app, ['Untitled note.md'])
  assert.match(read(join(library, 'Untitled note.md')), /^kept #/)
  assert.equal((await app.info()).sheet, null, 'saving asks nothing')

  // A document without a file gets a free name, and the panel hears about it from the disk.
  const saved = await app.run(`return window.api.save({ path: null, name: 'Untitled note', kind: 'markdown', content: 'two', choose: false })`)
  assert.equal(saved.path, join(library, 'Untitled note 2.md'))
  await shows(['Untitled note 2.md', 'Untitled note.md'])

  // Folders, and moving into them. The open tab follows and still saves without asking.
  await app.run(`await window.api.createEntry(${JSON.stringify(library)}, 'Ideas', true)`); await shows(['Ideas', 'Untitled note 2.md', 'Untitled note.md'])
  const spot = (name) => app.eval(`(() => { const r = document.querySelector('.workspace-row[aria-label="${name}"]').getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2] })()`)
  const [from, to] = [await spot('Untitled note.md'), await spot('Ideas')]
  await app.run(`
    const tree = document.querySelector('.workspace-tree'), row = document.querySelector('.workspace-row[aria-label="Untitled note.md"]')
    tree.setPointerCapture = () => {}
    const at = (el, type, [x, y]) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, isPrimary: true }))
    at(row, 'pointerdown', ${JSON.stringify(from)}); await new Promise((ok) => setTimeout(ok, 50))
    at(tree, 'pointermove', ${JSON.stringify([to[0], to[1] + 6])}); await new Promise((ok) => setTimeout(ok, 50))
    at(tree, 'pointerup', ${JSON.stringify(to)})`)
  await until('the move', () => existsSync(join(library, 'Ideas/Untitled note.md')))
  await app.type('moved '); await app.menu('Save'); await tabs(app, ['Untitled note.md'])
  assert.match(read(join(library, 'Ideas/Untitled note.md')), /moved/)
  assert.ok(!existsSync(join(library, 'Untitled note.md')))

  // To another folder, files and open tab included, and there again after a restart.
  const other = join(app.data, 'Elsewhere')
  mkdirSync(other)
  await app.menu('Change Library Folder…'); await app.choose(other); await app.answer('Cancel')
  assert.ok(existsSync(join(library, 'Ideas')), 'cancelled')
  await app.menu('Change Library Folder…'); await app.choose(other); await app.answer('Move Files')
  await until('the files', () => existsSync(join(other, 'Ideas/Untitled note.md')) && !existsSync(join(library, 'Ideas')))
  await app.type('again '); await app.menu('Save'); await tabs(app, ['Untitled note.md'])
  assert.match(read(join(other, 'Ideas/Untitled note.md')), /again/)
  await app.stop()
  const next = await App.start({ data: app.data })
  try {
    assert.equal((await next.run('return window.api.library()')).path, other)
    // A folder that is gone is not made again.
    rmSync(other, { recursive: true })
    assert.match(await next.run('return window.api.library().then(() => "", String)'), /can’t be found/)
    assert.ok(!existsSync(other))
  } finally { await next.stop() }
})

native('files of the first version move into the app’s own folder', (dir) => {
  mkdirSync(join(dir, 'Documents', 'Openfold'), { recursive: true })
  const plan = put(join(dir, 'Documents', 'Openfold'), 'plan.md', '# Plan')
  put(dir, 'recent.json', JSON.stringify([{ path: plan, opened: Date.now() }]))
  return { data: dir }
}, async (app) => {
  await until('the file', () => app.eval(`!!document.querySelector('.workspace-row[aria-label="plan.md"]')`))
  assert.equal(read(join(app.data, NAME, 'plan.md')), '# Plan')
  assert.ok(!existsSync(join(app.data, 'Documents', 'Openfold')))
  assert.deepEqual((await app.run('return window.api.recentFiles()')).map((r) => r.path), [join(app.data, NAME, 'plan.md')])
})

native('saves without losing anyone’s changes', (dir) => ({ args: ['a.md', 'dos.md', 'locked.md'], cwd: (put(dir, 'a.md', 'one\n'), put(dir, 'dos.md', 'x\r\ny\r\n'), chmodSync(put(dir, 'locked.md', 'keep\n'), 0o444), dir) }), async (app, dir) => {
  await tabs(app, ['a.md', 'dos.md', 'locked.md'])
  const a = join(dir, 'a.md')

  await select(app, 1); await sleep(500)
  await app.type('n'); await tabs(app, ['a.md', 'dos.md*', 'locked.md'])
  await app.key('s', 1, { cmd: true }); await tabs(app, ['a.md', 'dos.md', 'locked.md'])
  assert.equal(read(join(dir, 'dos.md')), 'nx\r\ny\r\n', 'line endings are kept')

  await select(app, 2); await sleep(500)
  await app.type('n'); await app.menu('Save'); await toast(app, 'read-only')
  assert.equal(read(join(dir, 'locked.md')), 'keep\n')
  await app.menu('Undo'); await tabs(app, ['a.md', 'dos.md', 'locked.md'])

  // Someone else writes the file: ask, and do what was answered.
  await select(app, 0); await sleep(500)
  await app.type('mine '); writeFileSync(a, 'theirs\n')
  await app.menu('Save')
  assert.deepEqual((await app.sheet()).buttons.toSorted(), ['Cancel', 'Overwrite', 'Save As…'])
  await app.answer('Cancel')
  assert.equal(read(a), 'theirs\n')
  await app.menu('Save'); await app.answer('Save As…')
  await app.choose(join(dir, 'dos.md')); await toast(app, 'open in another tab')
  assert.equal(read(join(dir, 'dos.md')), 'nx\r\ny\r\n')
  await app.menu('Save'); await app.answer('Overwrite')
  await until('the save', () => read(a) === 'mine one\n')

  // A second save in a row has nothing to ask. Without an extension the right one is added.
  await app.type('again '); await app.menu('Save'); await until('the save', () => read(a) === 'mine again one\n')
  await app.menu('Save As…'); await app.sheet(); await app.menu('New Canvas'); await app.choose(join(dir, 'copy'))
  await tabs(app, ['copy.md', 'dos.md', 'locked.md'])
  assert.equal(read(join(dir, 'copy.md')), read(a))
  put(dir, 'taken.md', 'precious')
  await app.menu('Save As…'); await app.choose(join(dir, 'taken')); await app.answer('Cancel')
  assert.equal(read(join(dir, 'taken.md')), 'precious')
})

native('opens files from every direction and explains the ones it cannot', {}, async (app, dir) => {
  const [md, board, png] = [put(dir, 'n.md', '# n'), put(dir, 'b.board', BOARD), put(dir, 'p.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))]
  // A second start hands its files, relative to its own folder, to the running app.
  const second = spawn(BINARY, ['n.md'], { env: app.env, cwd: dir })
  assert.equal(await new Promise((ok) => second.on('exit', ok)), 0)
  await tabs(app, ['n.md'])

  const bad = [put(dir, 'latin.md', Buffer.from([0x63, 0x61, 0x66, 0xe9])), put(dir, 'gone.md', 'x')]
  rmSync(bad[1])
  await app.menu('Open…'); await app.choose(...bad, board)
  await tabs(app, ['n.md', 'b.board'])
  const { labels } = await app.sheet()
  assert.match(labels.join(' '), /2 files could not be opened/)
  assert.match(labels.join(' '), /latin\.md: This file is not UTF-8/)
  assert.equal(await app.eval('1 + 1'), 2, 'the page runs on while a dialog is open')
  await app.answer('OK')
  await app.menu('Open…'); await app.choose(put(dir, 'broken.board', '{"type":"canvas-board"')); await toast(app, 'damaged or incomplete')

  // Dropped on the canvas: a card at that spot. A document and a board of the same name keep their own path.
  const spot = await app.eval(`(() => { const r = document.querySelector('section:not([hidden]) [data-testid=canvas]').getBoundingClientRect(); return [r.left + 200, r.top + 150, r.width] })()`)
  await app.send('drop', { paths: [png, md], x: Math.round(spot[0]), y: Math.round(spot[1]) })
  await until('the dropped elements', async () => (await app.eval(`document.querySelectorAll('section:not([hidden]) [data-element]').length`)) === 2)
  const placed = await app.eval(`(() => { const r = document.querySelector('section:not([hidden]) [data-element][data-type=image]').getBoundingClientRect(); return [r.left, r.top] })()`)
  assert.ok(Math.abs(placed[0] - spot[0]) < 4 && Math.abs(placed[1] - spot[1]) < 4, `dropped at ${spot}, placed at ${placed}`)

  // Dropped anywhere else: opened in place, so saving goes back to the file.
  mkdirSync(join(dir, 'other'))
  const twin = put(join(dir, 'other'), 'n.md', '# twin')
  await select(app, 0); await sleep(400)
  await app.send('drop', { paths: [md, twin], x: 300, y: 300 })
  await tabs(app, ['n.md', 'b.board*', 'n.md'])
  await app.type('saved '); await app.menu('Save')
  await until('the save', () => read(twin) === 'saved # twin')
  assert.equal(read(md), '# n')
})

native('asks before closing, as often as needed', (dir) => ({ args: ['a.md', 'b.md', 'c.md'], cwd: (['a', 'b', 'c'].forEach((n) => put(dir, `${n}.md`, n)), dir) }), async (app, dir) => {
  await tabs(app, ['a.md', 'b.md', 'c.md'])
  for (const i of [0, 1, 2]) { await select(app, i); await sleep(500); await app.type('new ') }
  await tabs(app, ['a.md*', 'b.md*', 'c.md*'])
  const asks = async (name) => until(`the question about ${name}`, async () => (await app.info()).sheet?.labels.join(' ').includes(name))

  await app.send('close')
  await asks('a.md'); await app.key('q', 12, { cmd: true }); await app.answer('Save')
  await asks('b.md'); await app.answer('Don’t Save')
  await asks('c.md'); await app.answer('Cancel')
  await sleep(2500)
  assert.equal(app.exited, undefined, 'cancelling keeps the app open')
  await tabs(app, ['a.md', 'b.md*', 'c.md*'])

  // Quit from the Dock, or a logout: not without asking either.
  await app.send('terminate'); await asks('b.md'); await app.answer('Cancel')
  assert.equal(app.exited, undefined)
  await app.key('q', 12, { cmd: true })
  await asks('b.md'); await app.answer('Don’t Save'); await asks('c.md'); await app.answer('Save')
  assert.deepEqual(await app.exit, { code: 0, signal: null })
  assert.deepEqual(['a', 'b', 'c'].map((n) => read(join(dir, `${n}.md`))), ['new a', 'b', 'new c'])
})

native('quits at once when nothing is unsaved', {}, async (app) => {
  await app.menu('New Canvas'); await tabs(app, ['Untitled canvas.board'])
  await app.key('w', 13, { cmd: true }); await tabs(app, [])
  await app.key('w', 13, { cmd: true })
  assert.deepEqual(await app.exit, { code: 0, signal: null })
})

native('starts the page again after a crash', {}, async (app) => {
  await app.menu('New Markdown Document'); await tabs(app, ['Untitled note.md'])
  await app.type('x'); await tabs(app, ['Untitled note.md*'])
  const { pid } = await app.send('page')
  assert.ok(pid > 1)
  process.kill(pid, 'SIGKILL')
  await until('another page process', async () => { const now = (await app.send('page')).pid; return now > 1 && now !== pid })
  await until('a fresh page', async () => (await app.send('ready')).ready && (await app.tabs())?.length === 0)
  await sleep(500)
  await app.menu('New Canvas'); await tabs(app, ['Untitled canvas.board'])
  await app.key('q', 12, { cmd: true })
  assert.deepEqual(await app.exit, { code: 0, signal: null })
})

native('stays running in the background when asked to', {}, async (app) => {
  mkdirSync(join(app.data, 'Library'))
  const plist = loginItem(app.data)
  await app.menu('New Markdown Document'); await tabs(app, ['Untitled note.md'])
  assert.equal((await app.info()).tray, 0)
  assert.deepEqual(await app.send('always', { on: true }), { on: true })
  assert.match(read(plist), /<string>--background<\/string>/)
  await until('the menu bar icon', async () => (await app.info()).tray === 1)
  await app.type('kept '); await tabs(app, ['Untitled note.md*'])

  await app.send('close')
  await until('the window to hide', async () => !(await app.info()).visible)
  assert.equal((await app.info()).sheet, null, 'nothing is lost, so nothing is asked')
  assert.equal(await app.run('await new Promise((ok) => setTimeout(ok, 100)); return await window.api.setPreview("probe", "", null)'), 'preview://localhost/probe/')

  // A second start at login changes nothing; one by the user shows the window.
  const again = (...args) => new Promise((ok) => spawn(BINARY, args, { env: app.env }).on('exit', ok))
  assert.equal(await again('--background'), 0); await sleep(500)
  assert.equal((await app.info()).visible, false)
  assert.equal(await again(), 0)
  await until('the window', async () => (await app.info()).visible)
  assert.ok((await app.text()).startsWith('kept '))

  // Logging out still asks, even from the background.
  await app.send('close'); await until('the window to hide', async () => !(await app.info()).visible)
  await app.send('terminate'); await app.answer('Cancel')
  assert.equal((await app.info()).visible, true)

  await app.send('close'); await until('the window to hide', async () => !(await app.info()).visible)
  assert.deepEqual(await app.send('always', { on: false }), { on: false })
  await until('the window', async () => (await app.info()).visible)
  await until('the icon to go', async () => (await app.info()).tray === 0)
  assert.equal(existsSync(plist), false)
})

native('adds a font file, shows and measures text in it, and keeps it', {}, async (app) => {
  await app.menu('New Canvas')
  await until('a board', () => app.eval(`!!document.querySelector('.canvas')`))
  const { system } = await app.run('return window.api.fontList()')
  assert.ok(system.includes('Helvetica') && system.includes('Courier New') && !system.some((n) => n.startsWith('.')), 'the installed fonts are listed')
  // A copy under a name of its own, so that nothing on this Mac can stand in for it.
  const file = join(app.data, 'Own.ttf'), bytes = readFileSync('/System/Library/Fonts/Supplemental/Courier New.ttf')
  const own = Buffer.from(bytes.toString('latin1').replaceAll('C\0o\0u\0r\0i\0e\0r\0 \0N\0e\0w', 'O\0p\0e\0n\0p\0l\0e\0a\0t\0 \0O').replaceAll('Courier New', 'Openpleat O'), 'latin1')
  writeFileSync(file, own)
  await app.run('window.picked = window.api.fontImport(); return true')
  await app.choose(file)
  assert.deepEqual(await app.run('return window.picked'), ['Openpleat O'])
  assert.deepEqual((await app.run('return window.api.fontList()')).added.map((f) => [f.family, f.source, f.faces.length]), [['Openpleat O', 'file', 1]])
  const svg = (font) => `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="40"><text x="5" y="28" font-size="24" font-family="'${font}', sans-serif">iiii WWWW</text></svg>`
  const png = (font) => app.run(`return [...await window.api.svgToPng(${JSON.stringify(svg(font))}, 1)].join()`)
  assert.equal(await png('Openpleat O'), await png('Courier New'))
  assert.notEqual(await png('Openpleat O'), await png('No Such Font'))
  // It is there again after a restart, in the page and in the frame that measures text.
  await app.stop()
  const again = await App.start({ data: app.data })
  try {
    const has = (doc) => `[...${doc}.fonts].some((f) => f.family.includes('Openpleat O') && f.status === 'loaded')`
    await until('the font in the page', () => again.eval(has('document')))
    await until('the font in the measuring frame', () => again.eval(`[...document.querySelectorAll('iframe[aria-hidden]')].some((i) => ${has('i.contentDocument')})`))
    await again.run(`await window.api.fontRemove('Openpleat O'); return true`)
    assert.deepEqual((await again.run('return window.api.fontList()')).added, [])
  } finally { await again.stop() }
})

// Only here: the web view of macOS has missed style changes that the one in the interface tests notices.
native('panels hide and show, from their buttons and from the menu', {}, async (app) => {
  await app.menu('New Canvas')
  await until('a board', () => app.eval(`!!document.querySelector('.canvas')`))
  const PANELS = [['sidebar', '.sidebar', 'Show or Hide Sidebar'], ['pages', '.layers', 'Show or Hide Pages and Layers'], ['properties', '.inspector', 'Show or Hide Properties']]
  const width = (css) => app.eval(`document.querySelector('${css}')?.offsetWidth ?? 0`), board = () => width('.canvas')
  for (const [name, css, item] of PANELS) for (const how of ['button', 'menu']) {
    const wide = await width(css), before = await board()
    assert.ok(wide > 100, `${name} starts open`)
    const flip = async (what) => { if (how === 'menu') await app.menu(item); else await app.eval(`document.querySelector('[aria-label="${what} ${name}"]').click()`); await sleep(300) }
    await flip('Hide')
    assert.equal(await width(css), 0, `${name} is gone after the ${how}`)
    assert.ok(await board() > before + wide - 20, `the board takes the room of ${name}`)
    await flip('Show')
    assert.equal(await width(css), wide, `${name} is back after the ${how}`)
    assert.equal(await board(), before)
  }
})
test('View > Dark changes window and page, and survives a restart', { timeout: 240_000 }, async () => {
  const data = scratch()
  let app = await App.start({ data })
  const looks = async () => { const i = await app.info(); return [i.appearance, i.follows, await app.eval('document.documentElement.dataset.theme')] }
  const becomes = (want) => until(`the theme ${want}`, async () => JSON.stringify(await looks()) === JSON.stringify(want)).catch(async (e) => { throw new Error(`${e.message}, found ${await looks()}`) })
  try {
    await app.menu('Light'); await becomes(['NSAppearanceNameAqua', false, 'light'])
    await app.menu('Dark'); await becomes(['NSAppearanceNameDarkAqua', false, 'dark'])
    await sleep(1000)
    await app.key('q', 12, { cmd: true }); await app.exit
    app = await App.start({ data })
    await becomes(['NSAppearanceNameDarkAqua', false, 'dark'])
    assert.deepEqual([(await app.menu('Dark', true)).checked, (await app.menu('Use System Theme', true)).checked], [true, false])
    await app.menu('Use System Theme')
    await until('following the system', async () => (await app.info()).follows)
    const [appearance, , theme] = await looks()
    assert.equal(theme, appearance === 'NSAppearanceNameDarkAqua' ? 'dark' : 'light')
    assert.equal((await app.menu('Use System Theme', true)).checked, true)
    await sleep(1000)
  } finally { await app.stop(); rmSync(data, { recursive: true, force: true }) }
})

test('starts at login without a window', { timeout: 240_000 }, async () => {
  const data = scratch()
  mkdirSync(join(data, 'Library'))
  let app = await App.start({ data })
  try {
    await app.send('always', { on: true })
    await app.key('q', 12, { cmd: true }); await app.exit
    app = await App.start({ data, args: ['--background'] })
    const info = await app.info()
    assert.deepEqual([info.visible, info.dock, info.active, info.tray], [false, false, false, 1])
    assert.equal(await app.eval('document.visibilityState'), 'hidden')
    // Pages in the background keep exact time, or MCP calls would take seconds.
    const waited = await app.run('const t = performance.now(); for (let i = 0; i < 20; i++) await new Promise((ok) => setTimeout(ok, 10)); return performance.now() - t')
    assert.ok(waited < 2000, `20 timers of 10 ms took ${waited} ms`)
    await app.key('q', 12, { cmd: true }); await app.exit

    // A login item that outlived the option removes itself.
    rmSync(join(data, 'always-running'))
    const late = spawn(BINARY, ['--background'], { env: app.env })
    assert.equal(await new Promise((ok) => late.on('exit', ok)), 0)
    assert.equal(existsSync(loginItem(data)), false)
  } finally { await app.stop(); rmSync(data, { recursive: true, force: true }) }
})

native('takes over what the app kept under its old name', (dir) => {
  const old = join(dir, 'com.sauravniraula.openfold')
  mkdirSync(join(old, 'Openfold/Plans'), { recursive: true })
  const plan = put(join(old, 'Openfold/Plans'), 'plan.md', '# Plan')
  put(old, 'library.json', '{"path":null}')
  put(old, 'recent.json', JSON.stringify([{ path: plan, opened: Date.now() }]))
  return { home: dir, data: join(dir, 'com.sauravniraula.openpleat') }
}, async (app) => {
  await until('the folder', () => app.eval(`!!document.querySelector('.workspace-row[aria-label="Plans"]')`))
  const plan = join(app.data, NAME, 'Plans/plan.md')
  assert.equal(read(plan), '# Plan')
  assert.ok(!existsSync(join(app.data, '../com.sauravniraula.openfold')))
  assert.deepEqual((await app.run('return window.api.recentFiles()')).map((r) => r.path), [plan])
})
