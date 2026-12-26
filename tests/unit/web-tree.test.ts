import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changes, CloudFile } from '../../src/shared/cloud'
import { badName, Files, openTree, pause, sameName, segment } from '../../src/renderer/src/web/tree'

const file = (id: string, name: string, parent: string | null, seq: number, more: Partial<CloudFile> = {}): CloudFile =>
  ({ id, workspace: 'w', parent, name, kind: name.includes('.') ? 'markdown' : 'folder', size: 0, version: 'v', seq, updated: 0, updatedBy: null, deleted: false, ...more })
const make = () => {
  const f = new Files('/Acme')
  f.apply([file('a', 'note.md', 'd', 1), file('d', 'Docs', null, 2), file('e', 'Deep', 'd', 3), file('b', 'plan.md', 'e', 4)])
  return f
}

describe('the names of a workspace and its files', () => {
  it('makes one part of a path from any name', () => {
    expect(['Acme', 'a/b\\c', '..', ' .x. ', 'one:\n2', ''].map(segment)).toEqual(['Acme', 'a-b-c', 'Workspace', 'x', 'one-2', 'Workspace'])
  })
  it('refuses what the desktop app refuses', () => {
    for (const name of ['', ' ', '.', '..', '../x.md', 'a/b.md', 'a\\b.md', 'c:d.md', '.hidden.md', 'x.md.', 'x.md ', ' x.md', 'CON', 'con.md', 'nul.board', 'Com1.md', 'LPT9.html', 'COM¹.md', 'a\0.md', 'why?.md', 'Thumbs.db', 'x'.repeat(201)]) expect(badName(name), name).toBeTruthy()
    for (const name of ['Console.md', 'com10.md', 'naïve café.md', '日本語.md', 'v1.2 notes.md', 'com.md']) expect(badName(name), name).toBeNull()
  })
  it('ignores case and how accents are written', () => {
    expect(sameName('Caf\u00e9.md', 'cafe\u0301.MD')).toBe(true)
    expect(sameName('a.md', 'b.md')).toBe(false)
  })
})

describe('the copy of the files', () => {
  it('finds paths in both directions, whatever came first', () => {
    const f = make()
    expect(f.pathOf('b')).toBe('/Acme/Docs/Deep/plan.md')
    expect(f.at('/Acme/Docs/Deep/plan.md')?.id).toBe('b')
    expect(f.at('/Acme')).toBeNull()
    for (const path of ['/Acme/', '/Acme/Docs/x', '/Acmes/Docs', 'Docs', '/Acme/docs']) expect(f.at(path), path).toBeUndefined()
    expect(f.in('d').map((x) => x.id).sort()).toEqual(['a', 'e'])
    expect(f.all().length).toBe(4)
  })

  it('has no path for what is in a folder that is not known', () => {
    const f = new Files('/Acme')
    expect(f.apply([file('a', 'note.md', 'd', 1)])).toEqual({ dirs: [], files: [] })
    expect([f.pathOf('a'), f.all()]).toEqual([null, []])
    expect(f.apply([file('d', 'Docs', null, 2)]).dirs).toEqual(['/Acme'])
    expect(f.pathOf('a')).toBe('/Acme/Docs/note.md')
  })

  it('says which folders changed, and which files are elsewhere', () => {
    const f = make()
    // New content moves nothing.
    expect(f.apply([file('a', 'note.md', 'd', 5, { version: 'v2' })])).toEqual({ dirs: [], files: [] })
    expect(f.get('a')?.version).toBe('v2')
    expect(f.apply([file('c', 'new.md', 'd', 6)])).toEqual({ dirs: ['/Acme/Docs'], files: [] })
    expect(f.apply([file('a', 'note.md', null, 7)])).toEqual({ dirs: ['/Acme/Docs', '/Acme'], files: [{ from: '/Acme/Docs/note.md', to: '/Acme/note.md' }] })
    // A folder takes everything in it along.
    const moved = f.apply([file('d', 'Papers', null, 8)])
    expect(moved.dirs).toEqual(['/Acme'])
    expect(moved.files).toEqual(expect.arrayContaining([{ from: '/Acme/Docs/Deep/plan.md', to: '/Acme/Papers/Deep/plan.md' }, { from: '/Acme/Docs/new.md', to: '/Acme/Papers/new.md' }]))
    expect(moved.files.length).toBe(2)
  })

  it('works out several moves of one answer from where each file was', () => {
    const f = make()
    expect(f.apply([file('d', 'Papers', null, 5), file('b', 'plan.md', null, 6)]).files).toEqual(expect.arrayContaining([{ from: '/Acme/Docs/note.md', to: '/Acme/Papers/note.md' }, { from: '/Acme/Docs/Deep/plan.md', to: '/Acme/plan.md' }]))
  })

  it('never goes back to something older', () => {
    const f = make()
    f.apply([file('a', 'newest.md', 'd', 9)])
    expect(f.apply([file('a', 'older.md', 'd', 7)])).toEqual({ dirs: [], files: [] })
    expect(f.pathOf('a')).toBe('/Acme/Docs/newest.md')
    expect(f.apply([file('a', 'newest.md', 'd', 10, { deleted: true })]).dirs).toEqual(['/Acme/Docs'])
    f.apply([file('a', 'newest.md', 'd', 9)])
    expect(f.at('/Acme/Docs/newest.md')).toBeUndefined()
    // It came back from the trash.
    f.apply([file('a', 'newest.md', 'd', 11)])
    expect(f.pathOf('a')).toBe('/Acme/Docs/newest.md')
  })

  it('does not get lost in folders that are inside each other', () => {
    const f = new Files('/Acme')
    f.apply([file('x', 'X', 'y', 1), file('y', 'Y', 'x', 2)])
    expect([f.pathOf('x'), f.all()]).toEqual([null, []])
  })
})

describe('keeping it current', () => {
  const pages: (Changes | Error)[] = [], asked: string[] = []
  let doc: EventTarget & { visibilityState: string }
  const answer = (files: CloudFile[], seq: number, more = false) => pages.push({ files, seq, more })
  beforeEach(() => {
    vi.useFakeTimers()
    pages.length = asked.length = 0
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', doc)
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      const next = pages.shift() ?? { files: [], seq: 0, more: false }
      if (next instanceof Error) throw next
      return Response.json(next)
    })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const start = async () => {
    answer([file('d', 'Docs', null, 1)], 1)
    const tree = openTree({ id: 'w', name: 'Acme' })
    await tree.load()
    return tree
  }

  it('reads all pages before it shows anything', async () => {
    answer([file('a', 'a.md', 'd', 1)], 1, true)
    answer([file('d', 'Docs', null, 2)], 2)
    const tree = openTree({ id: 'w', name: 'Acme' }), heard = vi.fn()
    tree.onChange(heard)
    await Promise.all([tree.load(), tree.load()])
    expect(asked).toEqual(['/api/v1/w/w/changes?since=0', '/api/v1/w/w/changes?since=1'])
    expect(tree.files.pathOf('a')).toBe('/Acme/Docs/a.md')
    expect(heard).not.toHaveBeenCalled()
  })

  it('looks every fifteen seconds while it can be seen, and at once on focus', async () => {
    const tree = await start(), heard = vi.fn()
    tree.onChange(heard)
    answer([file('n', 'n.md', null, 2)], 2)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(asked.at(-1)).toMatch(/since=1$/)
    expect(heard).toHaveBeenCalledWith({ dirs: ['/Acme'], files: [] })
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.length).toBe(3)
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked.length).toBe(3)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.length).toBe(4)
    // An empty answer with a lower seq does not start over.
    expect(asked.at(-1)).toMatch(/since=2$/)
  })

  it('waits longer after each failure, and recovers', async () => {
    expect([0, 1, 2, 3, 4, 9].map(pause)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000, 60_000])
    await start()
    pages.push(new Error('offline'), new Error('offline'))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(asked.length).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.length).toBe(3)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(asked.length).toBe(5)
  })

  it('tries again when the files could not be read at first', async () => {
    pages.push(new Error('offline'))
    const tree = openTree({ id: 'w', name: 'Acme' })
    await expect(tree.load()).rejects.toThrow('can’t be reached')
    answer([file('a', 'a.md', null, 1)], 1)
    await tree.load()
    expect(tree.files.all().length).toBe(1)
  })

  it('takes over its own changes at once and still asks for those before them', async () => {
    const tree = await start(), heard = vi.fn()
    tree.onChange(heard)
    answer([file('o', 'other.md', null, 2), file('m', 'mine.md', 'd', 3)], 3)
    expect(tree.took(file('m', 'mine.md', 'd', 3))).toBe('/Acme/Docs/mine.md')
    expect(heard).toHaveBeenLastCalledWith({ dirs: ['/Acme/Docs'], files: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.at(-1)).toMatch(/since=1$/)
    expect(heard).toHaveBeenLastCalledWith({ dirs: ['/Acme'], files: [] })
  })

  it('looks once more when something was done during a look', async () => {
    const tree = await start()
    void tree.sync()
    void tree.sync()
    await tree.sync()
    expect(asked.length).toBe(3)
  })
})
