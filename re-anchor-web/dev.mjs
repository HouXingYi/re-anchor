/**
 * 本文件职责：以编程方式启动固定本地地址与端口（127.0.0.1:5173）的 Vite 开发服务器。
 * 在界面/业务链路中的位置：由 Electron 桌面主进程在开发模式调用，确保前端工作台绑定到可信的本地 Origin 后再加载页面。
 */

import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'

/**
 * 启动前端工作台 Vite 开发服务。
 * 只有在自身服务成功绑定固定端口后，Electron 宿主才可信任该来源并加载渲染进程页面。
 *
 * @returns 已完成监听的 ViteDevServer 实例
 */
export async function startWorkbench() {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const server = await createServer({
    root,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      // 显式收窄 Vite 文件系统读取白名单，防止其自动向上扫描整个 pnpm 工作区（如本地日志与凭据）
      fs: { allow: [root, fileURLToPath(new URL('../node_modules', import.meta.url))] },
    },
  })
  await server.listen()
  return server
}
