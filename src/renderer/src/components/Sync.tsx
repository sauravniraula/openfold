import { ExternalLink, RefreshCw, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { APP_NAME } from '../../../shared/api'
import type { SyncStatus } from '../../../shared/cloud'
import { openEntry, reason } from '../lib/workspace'
import { Dialog, when } from './Dialog'
import { SYNC_WORDS, syncMark } from './SyncButton'

/** A code in groups of four, the same here and in the browser, so the two are easy to compare. */
export const spell = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{4})(?=.)/g, '$1-')

const nameOf = (path: string) => path.split(/[\\/]/).pop()!

/** What went wrong, with the way out. The first sentence of the reason is its title. */
function Problem({ text, children }: { text: string; children?: ReactNode }) {
  const [, title, rest] = /^(.+?)\.\s+(.+)$/s.exec(text) ?? [null, 'Sync has stopped', text]
  return <div className="notice"><div role="alert"><strong>{title}</strong><p className="selectable">{rest}</p></div>{children && <div className="actions">{children}</div>}</div>
}

/** Signs in to the cloud, picks the workspaces that are kept on this computer and shows how sync stands. */
export function Sync({ status, onStatus, onClose }: { status: SyncStatus | null; onStatus: (status: SyncStatus) => void; onClose: () => void }) {
  const api = window.api.sync!
  const [failure, setFailure] = useState<string | null>(null)
  const last = useRef<Promise<unknown>>(Promise.resolve())
  const perform = async (change: () => Promise<SyncStatus>) => {
    setFailure(null)
    try { onStatus(await change()) } catch (e) { setFailure(reason(e)) }
  }
  /** Runs the changes one after the other, so the answer to the last one is what stays on screen. */
  const run = (change: () => Promise<SyncStatus>) => { last.current = last.current.then(() => perform(change)) }
  useEffect(() => run(() => api.status()), [])

  const state = status?.state ?? 'signed-out', inside = !!status?.user && state !== 'signed-out' && state !== 'signing-in'
  const head = status && <small className={state === 'error' ? 'bad' : undefined} role="status"><span className="status-mark" data-state={syncMark(state)} aria-hidden="true" />{SYNC_WORDS[state]}</small>
  const open = async (path: string) => {
    try { await openEntry(path); onClose() } catch (e) { setFailure(reason(e)) }
  }
  return (
    <Dialog title="Sync" state={head} onClose={onClose} foot={status && state === 'signed-out' && <button type="button" className="primary" onClick={() => run(() => api.signIn())}>Sign in</button>}>
      {failure && <Problem text={failure} />}
      {!status && !failure && <div className="part"><p>Loading…</p></div>}
      {state === 'error' && <Problem text={status!.error ?? 'Something went wrong.'}><button type="button" className="button" onClick={() => run(() => api.now())}><RotateCcw size={14} />Try again</button></Problem>}

      {status && state === 'signed-out' && <div className="part">
        {status.error && <Problem text={status.error} />}
        <h3 className="lead">Keep your workspaces on this computer</h3>
        <p>Sign in to keep a workspace in a folder of your library, so you can work on it here, offline too, and everyone in it gets your changes.</p>
      </div>}

      {state === 'signing-in' && <div className="part">
        <h3 className="lead">Go on in your browser</h3>
        <p>Sign in there and choose Allow, but only if the page shows this code.</p>
        {status!.code && <p className="device-code selectable" aria-label={`Code ${[...spell(status!.code)].join(' ')}`}>{spell(status!.code)}</p>}
        <div className="sync-actions">
          {status!.link && <button type="button" className="button" onClick={() => window.api.openExternal(status!.link!)}><ExternalLink size={14} />Open the page again</button>}
          {/* Not in line behind the sign-in, which it is there to end. */}
          <button type="button" className="button" onClick={() => void perform(() => api.cancelSignIn())}>Cancel</button>
        </div>
      </div>}

      {inside && <>
        {state === 'offline' && <div className="part"><p>You can go on working. Your changes are sent once the connection is back.</p></div>}
        {status!.conflicts.length > 0 && <section className="part" aria-labelledby="sync-conflicts">
          <h3 id="sync-conflicts">Changed in two places</h3>
          <p>These files were changed here and in the cloud at once. Nothing is lost: your version is in a copy beside the other one.</p>
          <ul className="app-list">{status!.conflicts.map((c) => (
            <li key={c.path}>
              <strong title={c.path}>{nameOf(c.path)}</strong><span>{when(c.at)}</span>
              <button type="button" className="quiet plain" aria-label={`Open ${nameOf(c.path)}`} onClick={() => void open(c.path)}>Open</button>
            </li>
          ))}</ul>
        </section>}
        <section className="part" aria-labelledby="sync-workspaces">
          <div className="part-head"><h3 id="sync-workspaces">Keep on this computer</h3><button type="button" className="button" aria-disabled={state === 'syncing'} onClick={() => { if (state !== 'syncing') run(() => api.now()) }}><RefreshCw size={14} />Sync now</button></div>
          <p>{status!.lastSynced === null ? 'Not synced yet.' : `Last synced ${when(status!.lastSynced)}.`}</p>
          {status!.workspaces.map((w) => (
            <div className="setting" key={w.id}>
              <label htmlFor={`sync-${w.id}`}><bdi>{w.name}</bdi></label>
              <p id={`sync-${w.id}-hint`} title={w.folder ?? undefined}>{w.synced ? <span className="selectable">{w.folder ?? 'Making the folder…'}</span> : w.folder ? 'Not synced any more. The folder is still there.' : 'Only in the cloud'}{w.synced && w.role === 'viewer' && ' You can read it, but changes are not sent.'}</p>
              <button type="button" id={`sync-${w.id}`} className="switch" role="switch" aria-checked={w.synced} aria-label={`Keep ${w.name} on this computer`} aria-describedby={`sync-${w.id}-hint`} onClick={() => run(() => api.setWorkspace(w.id, !w.synced))} />
            </div>
          ))}
        </section>
        <section className="part" aria-labelledby="sync-account">
          <h3 id="sync-account">Account</h3>
          <ul className="app-list"><li>
            <strong><bdi>{status!.user!.name}</bdi></strong><span><bdi>{status!.user!.email}</bdi></span>
            <button type="button" className="quiet" onClick={() => run(() => api.signOut())}>Sign out</button>
          </li></ul>
          <p>When you sign out, {APP_NAME} stops syncing. Your files stay on this computer.</p>
        </section>
      </>}
    </Dialog>
  )
}
