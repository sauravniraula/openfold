import type { ReactNode } from 'react'
import type { RecentFile } from '../../../shared/api'
import { KindIcon } from './icons'

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function ago(ms: number) {
  const minutes = Math.round((ms - Date.now()) / 60_000)
  if (minutes > -60) return minutes > -1 ? 'Just now' : relative.format(minutes, 'minute')
  return minutes > -1440 ? relative.format(Math.round(minutes / 60), 'hour') : relative.format(Math.round(minutes / 1440), 'day')
}

/** The lower half of the start screen. `children` are the buttons that open something else. */
export function RecentFiles({ files, onOpen, children }: { files: RecentFile[]; onOpen: (path: string) => void; children: ReactNode }) {
  return (
    <section className="recent" aria-labelledby="recent-title">
      <header><h2 id="recent-title">Recent</h2>{children}</header>
      {files.length
        ? <ul>{files.map((f) => (
            <li key={f.path}><button title={f.path} onClick={() => onOpen(f.path)}>
              <KindIcon kind={f.kind} size={16} /><strong>{f.name}</strong><span className="grow">{f.folder}</span><time>{ago(f.opened)}</time>
            </button></li>
          ))}</ul>
        : <p>{window.api.web ? 'No recent files. Drop Markdown, HTML or .board files here to add them to this workspace.' : 'No recent files. Drop a Markdown, HTML or .board file anywhere in this window to open it.'}</p>}
    </section>
  )
}
