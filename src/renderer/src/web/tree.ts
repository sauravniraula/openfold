import type { DocKind, Entry } from '../../../shared/api'
import type { Changes, CloudFile } from '../../../shared/cloud'
import { call } from './http'

/** The list of files of the workspace, kept in the page. The only place that knows which file is behind a path. */

/** A workspace can have any name. In a path it is one part, and it stays the same while the page is open. */
export const segment = (name: string) => name.replace(/[\\/:\p{Cc}]+/gu, '-').replace(/^[\s.]+|[\s.]+$/g, '') || 'Workspace'
/** Two names that cannot be in one folder: as on most computers, case makes no difference. */
export const sameName = (a: string, b: string) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()

const ENDINGS: Record<DocKind, string[]> = { canvas: ['board'], markdown: ['md', 'markdown'], html: ['html', 'htm'] }
export const endings = (kind: DocKind) => ENDINGS[kind]
const BARRED = /[\p{Cc}\p{Cs}/\\:<>"|?*]/gu
const NOISE = ['node_modules', 'bower_components', '__pycache__', '$recycle.bin', 'system volume information', 'thumbs.db', 'desktop.ini']
/** Why a name can't be used, or null. The same rules as those of the server (cloud/src/names.ts), said before anything is sent. */
export function badName(name: string): string | null {
  if (!name.trim()) return 'Enter a name.'
  if (name.search(BARRED) >= 0) return 'A name can’t contain slashes, colons, control characters or any of < > " | ? *'
  if (/^[ .]|[ .]$/.test(name)) return 'A name can’t start or end with a dot or a space.'
  if (/^(con|prn|aux|nul|(com|lpt)[1-9¹²³])$/i.test(name.split('.')[0].trimEnd()) || NOISE.includes(name.toLowerCase())) return `“${name}” is a reserved name.`
  return new TextEncoder().encode(name).length > 200 ? 'This name is too long.' : null
}
/** A name from this computer without the characters that others do not allow. */
export const cleanName = (name: string) => name.replace(BARRED, '-').trim()

/** What a batch of changes did to the paths. */
export interface Moved {
  /** Folders whose listing is another one now. */
  dirs: string[]
  /** Files, not folders, that are at another path. */
  files: { from: string; to: string }[]
}

/** The copy itself, without any request. */
export class Files {
  private files = new Map<string, CloudFile>()
  private children = new Map<string | null, Set<string>>()
  /** Deleted files with the seq they went at, so that an answer from before cannot bring them back. */
  private gone = new Map<string, number>()

  constructor(readonly root: string) {}

  get(id: string): CloudFile | undefined { return this.files.get(id) }
  /** The path of a file, or null when a folder above it is gone or not known yet. */
  pathOf(id: string | null): string | null {
    const names: string[] = []
    for (let at = id; at !== null;) {
      const f = this.files.get(at)
      if (!f || names.length > 500) return null
      names.unshift(f.name)
      at = f.parent
    }
    return [this.root, ...names].join('/')
  }
  in(parent: string | null): CloudFile[] { return [...(this.children.get(parent) ?? [])].map((id) => this.files.get(id)!) }
  /** What is at a path: a file, null for the workspace itself, undefined for nothing. */
  at(path: string): CloudFile | null | undefined {
    if (path === this.root) return null
    if (!path.startsWith(`${this.root}/`)) return undefined
    let found = null as CloudFile | null
    for (const name of path.slice(this.root.length + 1).split('/')) {
      const next: CloudFile | undefined = this.in(found && found.id).find((f) => f.name === name)
      if (!next) return undefined
      found = next
    }
    return found
  }
  /** Everything that has a path. */
  all(): { file: CloudFile; path: string }[] {
    const out: { file: CloudFile; path: string }[] = []
    const walk = (parent: string | null, path: string) => this.in(parent).forEach((file) => {
      out.push({ file, path: `${path}/${file.name}` })
      if (file.kind === 'folder') walk(file.id, `${path}/${file.name}`)
    })
    walk(null, this.root)
    return out
  }

  /** Takes over what is newer than what is known, in any order. */
  apply(list: CloudFile[]): Moved {
    const next = list.filter((f) => f.seq > Math.max(this.files.get(f.id)?.seq ?? -1, this.gone.get(f.id) ?? -1))
    // Content that changed is the most common of all and moves nothing.
    const places = next.filter((f) => { const was = this.files.get(f.id); return f.deleted ? !!was : was?.name !== f.name || was.parent !== f.parent || was.kind !== f.kind })
    const moves = places.some((f) => this.files.has(f.id) && !f.deleted), dirs = new Set<string>()
    const before = moves ? this.all() : []
    const note = () => places.forEach((f) => { const at = this.files.get(f.id), dir = at && this.pathOf(at.parent); if (dir) dirs.add(dir) })
    note()
    for (const f of next) {
      const was = this.files.get(f.id)
      if (was) this.children.get(was.parent)!.delete(f.id)
      if (f.deleted) { this.files.delete(f.id); this.gone.set(f.id, f.seq); continue }
      this.gone.delete(f.id)
      this.files.set(f.id, f)
      this.children.set(f.parent, (this.children.get(f.parent) ?? new Set()).add(f.id))
    }
    note()
    const files = before.flatMap(({ file, path }) => { const to = file.kind === 'folder' ? null : this.pathOf(file.id); return to && to !== path ? [{ from: path, to }] : [] })
    return { dirs: [...dirs], files }
  }
}

export const entryOf = (f: CloudFile, path: string): Entry => ({ path, name: f.name, kind: f.kind })

/** A tab that is open all day asks 240 times an hour. The free plan of Workers has 100,000 requests a day for everyone together. */
const EVERY = 15_000, SLOWEST = 60_000
/** Time until the next look after this many failures in a row. */
export const pause = (failures: number) => Math.min(SLOWEST, EVERY * 2 ** failures)

export interface Tree {
  files: Files
  /** Resolves when the files are known for the first time. Rejects when they can't be read; the next call tries again. */
  load(): Promise<void>
  /** Looks for changes now. Never rejects. */
  sync(): Promise<void>
  /** Looks for changes if the last look was a while ago, as it can be while nobody sees the page. Never rejects. */
  fresh(): Promise<void>
  /** Takes over what the server answered to a change of our own. Returns its path. */
  took(file: CloudFile): string
  onChange(cb: (moved: Moved) => void): () => void
}

/** Keeps the files of a workspace current: at once when the page gets the focus, and every few seconds while it can be seen. */
export function openTree(workspace: { id: string; name: string }): Tree {
  const files = new Files(`/${segment(workspace.name)}`), heard = new Set<(moved: Moved) => void>()
  let seq = 0, known = false, failures = 0, again = false, readAt = 0
  let running: Promise<void> | null = null, timer: ReturnType<typeof setTimeout> | undefined

  const tell = (moved: Moved) => { if (known && (moved.dirs.length || moved.files.length)) heard.forEach((cb) => cb(moved)) }
  async function read() {
    const list: CloudFile[] = []
    let since = seq
    for (let more = true; more;) {
      const page = await call<Changes>(`/w/${workspace.id}/changes?since=${since}`, { signal: AbortSignal.timeout(30_000) })
      list.push(...page.files)
      // A page that leads nowhere must not be asked for for ever.
      more = page.more && page.seq > since
      since = Math.max(since, page.seq)
    }
    // All pages at once, because a folder can come on a later one than what is in it.
    const moved = files.apply(list)
    seq = since
    tell(moved)
    known = true
  }
  const visible = () => document.visibilityState === 'visible'
  function plan() {
    clearTimeout(timer)
    if (visible()) timer = setTimeout(() => void sync(), pause(failures))
  }
  /** One look at a time. Asking during one gives another one after it, because it may have missed what was just done. */
  function look(): Promise<void> {
    if (running) { again = true; return running }
    clearTimeout(timer)
    return (running = (async () => {
      try {
        do { again = false; await read() } while (again)
        failures = 0
        readAt = Date.now()
      } catch (e) { failures++; throw e } finally { running = null; plan() }
    })())
  }
  const sync = () => look().catch(() => {})
  const wake = () => { if (visible()) void sync(); else clearTimeout(timer) }
  window.addEventListener('focus', wake)
  window.addEventListener('online', wake)
  document.addEventListener('visibilitychange', wake)

  return {
    files, sync,
    load: () => (known ? Promise.resolve() : running ?? look()),
    fresh: () => (known && Date.now() - readAt < EVERY ? Promise.resolve() : (running ?? look()).catch(() => {})),
    took(file) {
      tell(files.apply([file]))
      // Someone else may have done something at the same time. `seq` stays, since what is before this change is not known.
      void sync()
      return files.pathOf(file.id) ?? `${files.root}/${file.name}`
    },
    onChange: (cb) => { heard.add(cb); return () => { heard.delete(cb) } }
  }
}
