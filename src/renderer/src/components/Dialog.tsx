import { X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { shield } from './McpApproval'

/** A dialog as described in design/DESIGN.md. `state` goes below the title, `foot` holds the buttons that stay while the body scrolls. */
export function Dialog({ title, state, foot, onClose, className = '', style, children }: { title: string; state?: ReactNode; foot?: ReactNode; onClose: () => void; className?: string; style?: CSSProperties; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null), id = useId()
  useLayoutEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    // A field to type in goes first. Otherwise the dialog itself, so that no button looks chosen.
    ;(el.querySelector<HTMLElement>('[data-first]') ?? el).focus()
    return () => el.close()
  }, [])
  // The button that was pressed can be gone with its view. The keyboard then stays with the dialog instead of the board.
  useEffect(() => { if (document.activeElement === document.body) dialog.current!.focus() })
  return (
    <dialog {...shield} ref={dialog} className={`dialog ${className}`} style={style} tabIndex={-1} onClick={(e) => { if (className.includes('popover') && e.target === e.currentTarget) onClose() }} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose() }}>
      <header className="dialog-head">
        <h2><span id={id}>{title}</span>{state}</h2>
        <button type="button" aria-label="Close" title="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="dialog-body">{children}</div>
      {foot && <div className="foot">{foot}</div>}
    </dialog>
  )
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
/** “just now”, “3 hours ago”, “in 6 days”. */
export function when(time: number): string {
  const minutes = Math.round((time - Date.now()) / 60_000), far = Math.abs(minutes)
  if (far < 2) return 'just now'
  return far < 60 ? relative.format(minutes, 'minute') : far < 1440 ? relative.format(Math.round(minutes / 60), 'hour') : relative.format(Math.round(minutes / 1440), 'day')
}
