import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src')
    }
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (
            id.includes('@codemirror/lang-') ||
            id.includes('@codemirror/legacy-modes')
          ) {
            return undefined
          }
          if (
            id.includes('@codemirror') ||
            id.includes('@uiw/react-codemirror') ||
            id.includes('@lezer/common') ||
            id.includes('@lezer/highlight') ||
            id.includes('@lezer/lr')
          ) {
            return 'vendor-codemirror'
          }
          if (id.includes('@xterm')) {
            return 'vendor-xterm'
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons'
          }
          if (id.includes('marked')) {
            return 'vendor-markdown'
          }
          if (id.includes('react-dom') || id.includes('/react/')) {
            return 'vendor-react'
          }
          return undefined
        }
      }
    }
  },
  server: {
    port: 5173
  }
})
