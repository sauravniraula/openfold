import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const port = Number(process.env.OPENPLEAT_PORT ?? 5317)
/** `VITE_TARGET=web` builds the page that `cloud/` serves. Everything else is the interface of the desktop app. */
const web = process.env.VITE_TARGET === 'web'

/** What only a page in a browser needs in its head. */
const head = {
  name: 'web-head',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { name: 'viewport', content: 'width=device-width, initial-scale=1' }, injectTo: 'head' as const },
    { tag: 'link', attrs: { rel: 'icon', href: '/icon.svg', type: 'image/svg+xml' }, injectTo: 'head' as const },
    { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/icon.png' }, injectTo: 'head' as const }
  ]
}

export default defineConfig({
  root: 'src/renderer',
  // Always replaced by a value, so the half that is not for this target is left out.
  define: { 'import.meta.env.VITE_TARGET': JSON.stringify(web ? 'web' : 'app') },
  plugins: [react(), ...(web ? [head] : [])],
  ...(web ? { publicDir: 'public-web' } : {}),
  clearScreen: false,
  server: { port, strictPort: true },
  build: { outDir: web ? '../../dist-web' : '../../dist', emptyOutDir: true, target: ['safari16', 'chrome110'], chunkSizeWarningLimit: 3000 }
})
