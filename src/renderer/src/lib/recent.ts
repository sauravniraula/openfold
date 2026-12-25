import { create } from 'zustand'
import type { RecentFile } from '../../../shared/api'

/** Documents opened or saved lately, newest first. The Rust core keeps the list between starts. */
export const useRecent = create<{ files: RecentFile[] }>(() => ({ files: [] }))

// The list is a convenience: when it cannot be read or written, everything else still works.
const show = (list: Promise<RecentFile[]>) => list.then((files) => useRecent.setState({ files }), () => {})
export const loadRecent = () => show(window.api.recentFiles())
export const noteRecent = (path: string) => show(window.api.noteRecent(path))
