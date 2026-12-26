import { tidy } from './auth'
import type { Env } from './env'
import { dropPrefix, dropUnused, dropWorkspace, keyOf } from './store'

const DAY = 24 * 60 * 60 * 1000
/** How long files stay in the trash. */
const TRASH = 30 * DAY
/** Of one run. What is left waits for the next one. */
const MAX_TRASH = 500, MAX_PAGES = 100

/** Removes for good what nobody can reach any more. Every step can be repeated, so a run that is cut off does no harm. */
export async function purge(env: Env): Promise<void> {
  // One that fails does not keep the others from their work.
  const failed = (await Promise.allSettled([tidy(env), workspaces(env), trash(env), versions(env), old(env, 'previews/'), old(env, 'uploads/')])).filter((r) => r.status === 'rejected')
  if (failed.length) throw new AggregateError(failed.map((r) => r.reason), 'Not everything could be purged')
}

/** What is left of deleted workspaces. Usually nothing: it is removed right after the deletion, unless that was cut off. */
async function workspaces(env: Env): Promise<void> {
  const { results } = await env.DB.prepare('SELECT id FROM dropped_workspace WHERE at < ? ORDER BY at LIMIT 20').bind(Date.now() - DAY / 24).all<{ id: string }>()
  for (const { id } of results) {
    await dropWorkspace(env, id)
    await env.DB.prepare('DELETE FROM dropped_workspace WHERE id = ?').bind(id).run()
  }
}

async function trash(env: Env): Promise<void> {
  const before = Date.now() - TRASH
  // From the inside out: a folder goes once nothing is in it any more. Each round takes one level.
  for (let left = MAX_TRASH; left > 0;) {
    const { results } = await env.DB.prepare(`SELECT id, workspace, kind, version FROM file f WHERE deleted < ?1
      AND NOT EXISTS (SELECT 1 FROM file x WHERE x.parent = f.id) ORDER BY deleted LIMIT ?2`).bind(before, Math.min(left, 100)).all<{ id: string; workspace: string; kind: string; version: string | null }>()
    if (!results.length) return
    const done: string[] = []
    for (const f of results) {
      // The content first. While the row is there, the next run finds what this one left.
      if (f.kind === 'folder' || await dropPrefix(env, keyOf(f, ''), 5000)) done.push(f.id)
    }
    if (!done.length) return
    await env.DB.prepare('DELETE FROM file WHERE deleted < ?1 AND id IN (SELECT value FROM json_each(?2))').bind(before, JSON.stringify(done)).run()
    left -= results.length
  }
}

/** Old versions that a Worker was about to delete when it stopped. See `commit` in store.ts. */
async function versions(env: Env): Promise<void> {
  const before = Date.now() - DAY / 24
  const { results } = await env.DB.prepare('SELECT DISTINCT workspace, file, version FROM dropping WHERE at < ? LIMIT 500').bind(before).all<{ workspace: string; file: string; version: string }>()
  for (const v of results) {
    // Entered anew by `dropUnused`, because an old row does not hold up anyone who writes the same content now.
    await dropUnused(env, { workspace: v.workspace, id: v.file }, v.version)
    await env.DB.prepare('DELETE FROM dropping WHERE file = ? AND version = ? AND at < ?').bind(v.file, v.version, before).run()
  }
}

/** Previews, whose links have expired, and uploads that were cut off. */
async function old(env: Env, prefix: string): Promise<void> {
  let cursor: string | undefined
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await env.FILES.list({ prefix, cursor })
    const keys = page.objects.filter((o) => o.uploaded.getTime() < Date.now() - DAY).map((o) => o.key)
    if (keys.length) await env.FILES.delete(keys)
    if (!page.truncated) return
    cursor = page.cursor
  }
}
