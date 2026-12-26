import type { SyncState, SyncStatus } from '../../../shared/cloud'
import './sync.css'

export const SYNC_WORDS: Record<SyncState, string> = {
  'signed-out': 'Off', 'signing-in': 'Waiting for your browser', idle: 'Up to date', syncing: 'Syncing…', offline: 'Offline', error: 'Needs attention'
}
/** Filled, half filled, struck through, a triangle or a ring: each state has its own shape. */
export const syncMark = (state: SyncState) => ({ 'signed-out': 'off', 'signing-in': 'busy', idle: 'on', syncing: 'busy', offline: 'offline', error: 'error' })[state]

/** Opens the settings of sync and always shows how it stands, as the MCP button beside it does. */
export function SyncButton({ status, onOpen }: { status: SyncStatus | null; onOpen: () => void }) {
  const state = status?.state ?? 'signed-out', copies = status?.conflicts.length ?? 0
  const label = `Sync: ${SYNC_WORDS[state].replace('…', '').toLowerCase()}${copies ? `, ${copies} ${copies === 1 ? 'copy' : 'copies'} to look at` : ''}`
  return (
    <button className="mcp-button" data-state={syncMark(state)} aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onOpen}>
      <span className="status-mark" data-state={syncMark(state)} aria-hidden="true" />Sync
    </button>
  )
}
