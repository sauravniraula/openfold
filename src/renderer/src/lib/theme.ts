import { create } from 'zustand'

export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]

const KEY = 'theme'
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const stored = localStorage.getItem(KEY) as Theme

/** What the person picked. What is shown is `data-theme` on the root element, which theme.css reads. */
export const useTheme = create<{ theme: Theme; shown: 'light' | 'dark' }>(() => ({ theme: THEMES.includes(stored) ? stored : 'system', shown: 'light' }))

function apply() {
  const { theme } = useTheme.getState()
  const shown = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme
  document.documentElement.dataset.theme = shown
  useTheme.setState({ shown })
}

export function setTheme(theme: Theme) {
  localStorage.setItem(KEY, theme)
  useTheme.setState({ theme })
  apply()
  window.api.setTheme(theme)
}

/** Call before the first render, so the window never shows the wrong theme. */
export function startTheme() {
  systemDark.addEventListener('change', apply)
  apply()
  window.api.setTheme(useTheme.getState().theme)
}
