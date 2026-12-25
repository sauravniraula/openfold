import { CodeXml, createLucideIcon, FileText } from 'lucide-react'
import type { DocKind } from '../../../shared/api'

/** A board: two things joined by a line. The app's own mark is Mark in Art.tsx, which stands for the whole app. */
export const BoardIcon = createLucideIcon('board', [
  ['rect', { x: '3', y: '3', width: '9', height: '9', rx: '1.5', key: 'doc' }],
  ['path', { d: 'M7.5 12c0 3.75 2 5.5 6 5.5', key: 'line' }],
  ['circle', { cx: '17.5', cy: '17.5', r: '3.75', fill: 'currentColor', key: 'shape' }]
])

const ICONS = { canvas: BoardIcon, markdown: FileText, html: CodeXml }

/** The one icon for a kind of document, wherever that kind appears. */
export function KindIcon({ kind, size = 14 }: { kind: DocKind; size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} className={`kind kind-${kind}`} />
}
