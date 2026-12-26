import { Eye } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useDocs } from '../lib/docs'
import { colorOf, initials, useLive, type LiveDoc } from '../lib/live'
import './presence.css'
import './sync.css'

const WORDS: Partial<Record<LiveDoc['state'], string>> = { connecting: 'Connecting…', offline: 'Offline', 'signed-out': 'Signed out', forbidden: 'No access', 'too-large': 'Too large to save', broken: 'Not saved here' }
const MOST = 4

/** Who else has the open document open, and how it is connected when there is something to say about that. Nothing in the desktop app. */
export function Presence() {
  const active = useDocs((s) => s.active), live = useLive((s) => (active ? s[active] : undefined))
  // Most documents are there before anyone could read that they are coming.
  const connecting = live?.state === 'connecting', [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!connecting) return
    const t = setTimeout(() => setSlow(true), 800)
    return () => clearTimeout(t)
  }, [connecting, active])
  if (!window.api.web) return null
  const people = live?.people ?? [], more = people.length - MOST, words = !live || (connecting && !slow) ? '' : (live.state === 'offline' && live.unsent ? 'Offline, keep this tab open' : (WORDS[live.state] ?? (live.canEdit ? '' : 'View only')))
  // Each state has a shape of its own, as with sync.
  const mark = words === 'View only' ? <Eye size={14} /> : words && <i className="status-mark" data-state={live!.state === 'offline' ? 'offline' : live!.state === 'connecting' ? 'busy' : 'error'} aria-hidden="true" />
  return (
    <div className="presence">
      {people.length > 0 && (
        <ul aria-label="Also here">
          {people.slice(0, MOST).map((p) => (
            <li key={p.id} title={p.name} data-person={colorOf(p.id)}>
              <span aria-hidden="true">{initials(p.name)}</span>
              {p.image && <img src={p.image} alt="" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.hidden = true }} />}
              <span className="name">{p.name}</span>
            </li>
          ))}
          {more > 0 && <li className="more" title={people.slice(MOST).map((p) => p.name).join(', ')}><span aria-hidden="true">+{more}</span><span className="name">{more} more</span></li>}
        </ul>
      )}
      {/* Always present, so screen readers announce what changes. */}
      <span className="live-state" role="status" aria-live="polite" data-state={live?.state}>{mark}{words}</span>
    </div>
  )
}
