import type { ReactNode } from 'react'

/** The app's mark: the app icon in one colour, on an 18 px grid. The same drawing as build/mark.svg. */
export function Mark({ size = 18 }: { size?: number }) {
  return <svg className="mark" width={size} height={size} viewBox="0 0 18 18" aria-hidden="true"><path d="M5 1H13A4 4 0 0 1 17 5V13A4 4 0 0 1 13 17H5A4 4 0 0 1 1 13V5A4 4 0 0 1 5 1ZM6.5 4V8H11V9C11 11.8 12.6 13.5 15.4 13.7A2.5 2.5 0 0 0 15.5 13V5A2.5 2.5 0 0 0 13 2.5H5A2.5 2.5 0 0 0 2.71 4ZM7.5 4L11 7H7.5Z" fill="currentColor" /></svg>
}

/**
 * The line drawing of the permission dialog: an app asks to reach this one. Solid is what is there, dashed what nobody has
 * verified. Empty places have no drawings, only words.
 */
const DRAWINGS: Record<'request', [width: number, height: number, drawing: ReactNode]> = {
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
