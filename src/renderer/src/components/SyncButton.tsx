import type { SyncState, SyncStatus } from '../../../shared/cloud'
import './sync.css'

export const SYNC_WORDS: Record<SyncState, string> = {
  'signed-out': 'Off', 'signing-in': 'Waiting for your browser', idle: 'Up to date', syncing: 'Syncing…', offline: 'Offline', error: 'Needs attention'
}
/** Filled, half filled, struck through, a triangle or a ring: each state has its own shape. */
export const syncMark = (state: SyncState, copies = 0) => (copies && state === 'idle' ? 'look' : { 'signed-out': 'off', 'signing-in': 'busy', idle: 'on', syncing: 'busy', offline: 'offline', error: 'error' }[state])
/** Two versions of a file are kept, and someone has to look at them. Nothing has failed. */
export const copiesIn = (copies: number) => `${copies} ${copies === 1 ? 'file' : 'files'} changed in two places`

/** Opens the settings of sync and always shows how it stands, as the MCP button beside it does. */
export function SyncButton({ status, onOpen }: { status: SyncStatus | null; onOpen: () => void }) {
  const state = status?.state ?? 'signed-out', copies = status?.conflicts.length ?? 0
  const label = `Sync: ${SYNC_WORDS[state].replace('…', '').toLowerCase()}${copies ? `, ${copiesIn(copies)}` : ''}`
  return (
    <button className="mcp-button" data-state={syncMark(state, copies)} aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onOpen}>
      <span className="status-mark" data-state={syncMark(state, copies)} aria-hidden="true" />Sync
    </button>
  )
}
