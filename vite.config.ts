import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const port = Number(process.env.OPENPLEAT_PORT ?? 5317)

export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  clearScreen: false,
  server: { port, strictPort: true },
  build: { outDir: '../../dist', emptyOutDir: true, target: ['safari16', 'chrome110'], chunkSizeWarningLimit: 3000 }
})
