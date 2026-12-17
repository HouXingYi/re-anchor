/**
 * 本文件职责：配置 Re:Anchor 前端工作台的 Vite 构建、分包策略与开发态安全策略插件。
 * 在界面/业务链路中的位置：前端工程构建入口配置，服务于桌面端内置浏览器工作台的开发调试与产物打包。
 */

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // 使用相对路径，确保打包后的静态资源可在 Electron 本地文件协议或任意子路径下加载
  base: './',
  build: {
    rollupOptions: {
      output: {
        // 将更新频率较低的第三方基础库拆分为独立 chunk，避免与工作台业务代码混打影响缓存复用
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
      // 仅在开发服务器（serve）模式下放宽 index.html 中的 CSP，以允许 Vite HMR 内联脚本与 WebSocket 连接
      name: 'dev-refresh-csp',
      apply: 'serve',
      transformIndexHtml: (html) =>
        html
          .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
          .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:5173"),
    },
  ],
})
