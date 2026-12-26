import { createRoot } from 'react-dom/client'
import type { Api } from '../../shared/api'
import type { Cloud } from './App'
import { loadFonts } from './lib/fonts'
import { openLinksOutside } from './lib/links'
import { useDocs } from './lib/docs'
import { startTheme } from './lib/theme'
import './theme.css'
import './lib/markdown.css'
import './app.css'

declare global { interface Window { api: Api } }

async function start() {
  let cloud: Cloud | null = null
  // Tests install their own `window.api` before the page loads.
  if (!window.api) {
    // Known when the page is built, so the app and the web version each contain only their own half.
    if (import.meta.env.VITE_TARGET === 'web') {
      const { startWeb } = await import('./web/main')
      cloud = await startWeb()
      // Signing in, a shared document or another page is showing instead of the app.
      if (!cloud) return
    } else {
      const { connectCore, bridgeFileDrops } = await import('./lib/tauri-api')
      window.api = await connectCore()
      bridgeFileDrops()
    }
  }
  startTheme()
  void loadFonts()
  window.api.setAutoSave(useDocs.getState().autoSave)
  openLinksOutside()
  const { App } = await import('./App')
  createRoot(document.getElementById('root')!).render(<App cloud={cloud} />)
  if (import.meta.env.VITE_TARGET === 'web') return
  const { startMcpBridge } = await import('./lib/commands')
  startMcpBridge()
}
void start()
