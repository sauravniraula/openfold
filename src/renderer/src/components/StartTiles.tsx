import type { DocKind } from '../../../shared/api'

/** Small drawings of what each kind of document looks like. Their colours are the --art-* tokens, so they suit both themes. */
const ART: Record<DocKind, React.ReactNode> = {
  canvas: (
    <svg viewBox="0 0 440 232" aria-hidden="true">
      <path className="art-link" d="M184 82h70M310 128C310 156 322 171 338 171" />
      <path className="art-link" d="m248 76 7 6-7 6M333 165l7 6-7 6" />
      <path className="art-sheet" d="M44.500 36.500H158.500L184.500 62.500V188.500a8 8 0 0 1-8 8H44.500a8 8 0 0 1-8-8V44.500a8 8 0 0 1 8-8Z" />
      <path className="art-edge" d="M158.500 36.500V54.500a8 8 0 0 0 8 8H184.500" />
      <path className="art-text" d="M50 98h112M50 111h96M50 124h104" />
      <path className="art-title" d="M50 72h72" />
      <rect className="art-check" x="49" y="140" width="10" height="10" rx="3" />
      <rect className="art-box" x="49.750" y="160.750" width="8.500" height="8.500" rx="2.500" />
      <path className="art-text" d="M68 145h70M68 165h52" />
      <rect className="art-sheet" x="256.500" y="36.500" width="148" height="91" rx="8" />
      <path className="art-edge" d="M256.500 58.500h148" />
      <path className="art-text" d="M270 47.500h36M270 91h96" />
      <path className="art-title" d="M270 76h58" />
      <rect className="art-button" x="269" y="102" width="40" height="14" rx="4" />
      <circle className="art-circle" cx="368" cy="171" r="25" />
      <path className="art-guide" d="M22 196.500h396" />
      <g className="art-shape">
        <rect className="art-note" x="214" y="142" width="74" height="54" rx="4" />
        <path className="art-note-text" d="M226 158h44M226 170h28" />
      </g>
    </svg>
  ),
  markdown: (
    <svg viewBox="0 0 120 100" aria-hidden="true">
      <path className="art-title" d="M18 26h50" />
      <path className="art-text" d="M18 42h84M18 53h72" />
      <rect className="art-check" x="17" y="64" width="9" height="9" rx="2.500" />
      <rect className="art-box" x="17.750" y="79.750" width="7.500" height="7.500" rx="2" />
      <path className="art-text" d="M34 68.500h50M34 83.500h36" />
    </svg>
  ),
  html: (
    <svg viewBox="0 0 120 100" aria-hidden="true">
      <path className="art-code" d="M14 26h18M20 39h24M20 52h16M20 65h24M14 78h13" />
      <path className="art-edge" d="M58.500 14v72" />
      <path className="art-title" d="M72 28h28" />
      <path className="art-text" d="M72 43h34M72 54h26" />
      <rect className="art-button" x="71" y="66" width="30" height="13" rx="4" />
    </svg>
  )
}

export function StartTiles({ kinds, onPick }: { kinds: [kind: DocKind, title: string, text: string][]; onPick: (kind: DocKind) => void }) {
  return (
    <div className="kinds">
      {kinds.map(([kind, title, text]) => (
        <button key={kind} data-kind={kind} onClick={() => onPick(kind)}>
          <span className="art">{ART[kind]}</span>
          <span className="words"><strong>{title}</strong> <span>{text}</span></span>
        </button>
      ))}
    </div>
  )
}
