import type { ReactNode } from 'react'

/** The app's mark: the app icon in one colour, on an 18 px grid. The same drawing as build/mark.svg. */
export function Mark({ size = 18 }: { size?: number }) {
  return <svg className="mark" width={size} height={size} viewBox="0 0 18 18" aria-hidden="true"><path d="M5 1H13A4 4 0 0 1 17 5V13A4 4 0 0 1 13 17H5A4 4 0 0 1 1 13V5A4 4 0 0 1 5 1ZM6.5 4V8H11V9C11 11.8 12.6 13.5 15.4 13.7A2.5 2.5 0 0 0 15.5 13V5A2.5 2.5 0 0 0 13 2.5H5A2.5 2.5 0 0 0 2.71 4ZM7.5 4L11 7H7.5Z" fill="currentColor" /></svg>
}

/**
 * Line drawings for empty places, in the hand of the app icon: something stands on the land, and its right edge runs on
 * as the horizon. Solid is what is there, dashed what is missing or not verified. Never put them where work is shown.
 */
const DRAWINGS: Record<'drop' | 'folder' | 'apps' | 'request', [width: number, height: number, drawing: ReactNode]> = {
  drop: [150, 48, <>
    <path d="M10 44.500V6.500H26L36.500 17V24C36.500 38 44 44.500 60 44.500H149" /><path d="M26 6.500V17H36.500" />
    <path className="faint" d="M17 25.500h12M17 32.500h12" />
    <path d="M102.500 8v24M94.500 24.500l8 8 8-8" />
  </>],
  folder: [120, 40, <>
    <path d="M6.500 36.500V8.500a3 3 0 0 1 3-3h9l4.500 5h16a3 3 0 0 1 3 3V19C42 31 49 36.500 62 36.500H119" />
    <path className="missing" d="M74.500 36.500v-18h9l5 5v13" />
  </>],
  apps: [84, 40, <>
    <rect className="missing" x="3.500" y="9.500" width="20" height="20" rx="5" />
    <path className="missing" d="M27 19.500h16" />
    <path d="M47.500 36.500V5.500H60L68.500 14v6c0 11 5 16.500 15 16.500" /><path d="M60 5.500V14H68.500" />
  </>],
  request: [130, 40, <>
    <rect className="missing" x="1.500" y="4.500" width="31" height="31" rx="8" />
    <path d="M44 20.500h36M72.500 13l7.500 7.500-7.500 7.500" />
    <path className="solid" transform="translate(92 2) scale(2)" d="M5 1H13A4 4 0 0 1 17 5V13A4 4 0 0 1 13 17H5A4 4 0 0 1 1 13V5A4 4 0 0 1 5 1ZM6.5 4V8H11V9C11 11.8 12.6 13.5 15.4 13.7A2.5 2.5 0 0 0 15.5 13V5A2.5 2.5 0 0 0 13 2.5H5A2.5 2.5 0 0 0 2.71 4ZM7.5 4L11 7H7.5Z" />
  </>]
}

export function LineArt({ of }: { of: keyof typeof DRAWINGS }) {
  const [width, height, drawing] = DRAWINGS[of]
  return <svg className="line-art" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">{drawing}</svg>
}
