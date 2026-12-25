import { createRoot } from 'react-dom/client'
import type { Api } from '../../shared/api'
import { loadFonts } from './lib/fonts'
import { openLinksOutside } from './lib/links'
import { useDocs } from './lib/docs'
import { startTheme } from './lib/theme'
import './theme.css'
import './lib/markdown.css'
import './app.css'

declare global { interface Window { api: Api } }

async function start() {
  // Tests install their own `window.api` before the page loads.
  if (!window.api) {
    const { tauriApi, bridgeFileDrops } = await import('./lib/tauri-api')
    window.api = tauriApi
    bridgeFileDrops()
  }
  startTheme()
  void loadFonts()
  window.api.setAutoSave(useDocs.getState().autoSave)
  openLinksOutside()
  const { App } = await import('./App')
  createRoot(document.getElementById('root')!).render(<App />)
  const { startMcpBridge } = await import('./lib/commands')
  startMcpBridge()
}
void start()
