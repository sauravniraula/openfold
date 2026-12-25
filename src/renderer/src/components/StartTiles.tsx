import type { DocKind } from '../../../shared/api'
import { KindIcon } from './icons'

/** What a person can make: one row for each kind of document, with the keys that do the same. */
export function StartTiles({ kinds, onPick }: { kinds: [kind: DocKind, title: string, text: string, keys: string][]; onPick: (kind: DocKind) => void }) {
  return (
    <div className="kinds">
      {kinds.map(([kind, title, text, keys]) => (
        <button key={kind} data-kind={kind} onClick={() => onPick(kind)}>
          <KindIcon kind={kind} size={20} /><strong>{title}</strong> <span className="grow">{text}</span><kbd aria-hidden="true">{keys}</kbd>
        </button>
      ))}
    </div>
  )
}
