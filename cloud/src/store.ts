import type { CloudFile } from '../../src/shared/cloud'
import type { Env } from './env'
import { fail } from './http'

export const keyOf = (f: { workspace: string; id: string }, version: string) => `w/${f.workspace}/f/${f.id}/${version}`
export const blobKey = (f: { workspace: string; id: string }, sha: string) => `w/${f.workspace}/f/${f.id}/b/${sha}`

export const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
export async function sha256(data: ArrayBuffer | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
}

/** A row of the table `file`. */
export interface FileRow {
  id: string; workspace: string; parent: string | null; name: string; kind: CloudFile['kind']; size: number
  version: string | null; seq: number; updated: number; updated_by: string | null; deleted: number | null
}
export const COLUMNS = 'id, workspace, parent, name, kind, size, version, seq, updated, updated_by, deleted'
export const fromRow = (r: FileRow): CloudFile => ({
  id: r.id, workspace: r.workspace, parent: r.parent, name: r.name, kind: r.kind, size: r.size,
  version: r.version, seq: r.seq, updated: r.updated, updatedBy: r.updated_by, deleted: r.deleted !== null
})

/** Raises the seq of a workspace. Goes first in the batch of a change, which then uses `SEQ`. Batches run one after the other, so who sees a seq also sees everything before it. */
export const raise = (env: Env, workspace: string) =>
  env.DB.prepare('INSERT INTO workspace_seq (workspace, seq) VALUES (?1, 1) ON CONFLICT (workspace) DO UPDATE SET seq = seq + 1').bind(workspace)
/** The seq that `raise` just made. The workspace has to be the first parameter of the statement. */
export const SEQ = '(SELECT seq FROM workspace_seq WHERE workspace = ?1)'

/** Null when there is no such file in the workspace or it is in the trash. */
export async function fileOf(env: Env, workspace: string, id: string): Promise<CloudFile | null> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM file WHERE id = ? AND workspace = ? AND deleted IS NULL`).bind(id, workspace).first<FileRow>()
  return row && fromRow(row)
}

/** Writes a new version if the file still is at `file.version`, and returns null when it is not. */
export async function commitContent(env: Env, file: CloudFile, data: Uint8Array, by: string | null): Promise<CloudFile | null> {
  const version = await sha256(data)
  return commit(env, file, { version, size: data.byteLength, put: () => env.FILES.put(keyOf(file, version), data) }, by)
}

/** Deleting an object never takes this long. A row in `dropping` that is older was left by a Worker that stopped. */
const DROP_TIME = 30_000

/**
 * The same for content that is not in memory. `put` writes it to its key and can be asked again.
 *
 * D1 must never point at an object that is not there, and an object is named by its content: while one request
 * deletes a version nobody uses, another can write that content again. So a version is entered in `dropping` in the
 * same transaction that finds it unused, no file is pointed at a version that is in there, and since the object
 * may have gone between writing it and pointing at it, it is looked for afterwards.
 */
export async function commit(env: Env, file: CloudFile, next: { version: string; size: number; put: () => Promise<unknown> }, by: string | null): Promise<CloudFile | null> {
  if (next.version === file.version) {
    const now = await fileOf(env, file.workspace, file.id)
    return now?.version === file.version ? now : null
  }
  await next.put()
  const token = crypto.randomUUID()
  for (let tries = 0; ; tries++) {
    const now = Date.now()
    const change = env.DB.batch<FileRow>([
      raise(env, file.workspace),
      env.DB.prepare(`UPDATE file SET version = ?3, size = ?4, updated = ?5, updated_by = ?6, seq = ${SEQ}
        WHERE id = ?2 AND workspace = ?1 AND version = ?7 AND kind <> 'folder' AND deleted IS NULL
          AND NOT EXISTS (SELECT 1 FROM dropping WHERE file = ?2 AND version = ?3 AND at > ?8)
        RETURNING ${COLUMNS}`).bind(file.workspace, file.id, next.version, next.size, now, by, file.version, now - DROP_TIME),
      env.DB.prepare(`INSERT INTO dropping (workspace, file, version, token, at) SELECT ?1, ?2, ?3, ?4, ?5
        WHERE EXISTS (SELECT 1 FROM file WHERE id = ?2 AND version = ?6 AND seq = ${SEQ})`).bind(file.workspace, file.id, file.version, token, now, next.version)
    ])
    const [, changed] = await change.catch(async (e) => {
      // The change may be there although the answer got lost, so this looks at the list first.
      await dropUnused(env, file, next.version).catch((again) => console.error(again))
      throw e
    })
    const row = changed.results[0]
    if (row) {
      if (!await env.FILES.head(keyOf(file, next.version))) await next.put()
      await drop(env, file, file.version!, token)
      return fromRow(row)
    }
    const there = await fileOf(env, file.workspace, file.id)
    if (there?.version !== file.version || tries === 20) {
      await dropUnused(env, file, next.version)
      if (there && there.version === file.version) throw fail('unavailable', `“${file.name}” is busy. Try again in a moment.`)
      return null
    }
    await new Promise((r) => setTimeout(r, 25 * (tries + 1)))
  }
}

/** Deletes a version unless the file is at it, also when the file is in the trash. */
export async function dropUnused(env: Env, file: { workspace: string; id: string }, version: string): Promise<void> {
  const token = crypto.randomUUID()
  const { meta } = await env.DB.prepare(`INSERT INTO dropping (workspace, file, version, token, at) SELECT ?1, ?2, ?3, ?4, ?5
    WHERE NOT EXISTS (SELECT 1 FROM file WHERE id = ?2 AND version = ?3)`).bind(file.workspace, file.id, version, token, Date.now()).run()
  if (meta.changes) await drop(env, file, version, token)
}

async function drop(env: Env, file: { workspace: string; id: string }, version: string, token: string): Promise<void> {
  try {
    await env.FILES.delete(keyOf(file, version))
    await env.DB.prepare('DELETE FROM dropping WHERE file = ? AND version = ? AND token = ?').bind(file.id, version, token).run()
  } catch (e) {
    // The change itself is done. The row stays, so `purge` tries again.
    console.error('An old version could not be deleted', e)
  }
}

/** Deletes everything below a prefix, at most `limit` objects, and says whether nothing is left. */
export async function dropPrefix(env: Env, prefix: string, limit = Infinity): Promise<boolean> {
  for (let done = 0; ; ) {
    const page = await env.FILES.list({ prefix, limit: 1000 })
    if (page.objects.length) await env.FILES.delete(page.objects.map((o) => o.key))
    done += page.objects.length
    if (!page.truncated) return true
    if (done >= limit) return false
  }
}

const openRooms = async (env: Env, workspace: string) =>
  (await env.DB.prepare('SELECT file FROM open_room WHERE workspace = ?').bind(workspace).all<{ file: string }>()).results.map((r) => env.ROOM.get(env.ROOM.idFromName(r.file)))

/** Every room is told, also when one of them fails. */
async function tell(calls: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(calls)).find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
}

/** Tells the open rooms that a person was removed or has another role. */
export async function accessChanged(env: Env, workspace: string, user: string): Promise<void> {
  await tell((await openRooms(env, workspace)).map((room) => room.accessChanged(user)))
}

/** Closes the rooms of a workspace and deletes its content. The rows of its files may be gone already. */
export async function dropWorkspace(env: Env, workspace: string): Promise<void> {
  // An empty name would be the prefix of every workspace.
  if (!workspace) throw new Error('No workspace')
  // What is in R2 goes in any case. A room that could not be closed finds no file to write to.
  const closed = await openRooms(env, workspace).then((rooms) => tell(rooms.map((room) => room.close()))).then(() => null, (e: unknown) => e)
  await dropPrefix(env, `w/${workspace}/`)
  await dropPrefix(env, `previews/${workspace}/`)
  await env.DB.prepare('DELETE FROM dropping WHERE workspace = ?').bind(workspace).run()
  if (closed) throw closed
}
