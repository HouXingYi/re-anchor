import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      output: {
        // Keep infrequently changed libraries separate from workbench feature code.
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react'
          if (id.includes('/node_modules/antd/')) return 'antd'
          return 'components'
        },
      },
    },
  },
  plugins: [
    react(),
    {
      name: 'dev-refresh-csp',
      apply: 'serve',
      transformIndexHtml: (html) =>
        html
          .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
          .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:5173"),
    },
  ],
})
