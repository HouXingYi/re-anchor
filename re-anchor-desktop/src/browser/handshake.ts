/**
 * @file 本地回环握手 HTTP 服务模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 在本机 `127.0.0.1` 随机空闲端口上启动极简 HTTP 服务，仅响应带随机 `nonce` 的 `GET /handshake?nonce=...` 请求，
 * 返回无脚本的空 HTML 文档，以便内置扩展的内容脚本注入该文档并向中继页上报其真实的 Chromium `tabId`。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`main.ts`（应用启动时创建，退出时关闭）及 `testing/smoke.ts`、`testing/workbench-test.ts`。
 * - 下游交互方：`browser/browser.ts`（`Page.bind()` 加载 `/handshake?nonce=<uuid>` 完成 `WebContentsView` 与扩展 `tabId` 的精确绑定）。
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * 启动本地回环握手服务，用于将原生 `WebContentsView` 与扩展内容脚本上报的 Chromium `tabId` 进行一一配对。
 * 因为 `about:blank` 或自定义协议不会触发普通 HTTP 扩展内容脚本，必须提供一个最小化 HTTP 文档完成首次握手。
 *
 * @returns 包含服务源站地址 `origin`（如 `http://127.0.0.1:<port>`）和关闭函数 `close` 的句柄对象。
 */
export async function startHandshake() {
  const server = createServer((request, response) => {
    // 仅放行带合法字符集 nonce 的 GET /handshake，其余路径一律返回 404。
    if (request.method !== 'GET' || !/^\/handshake\?nonce=[\w-]+$/.test(request.url ?? '')) {
      response.writeHead(404).end()
      return
    }
    response
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        // 禁止握手页加载或执行任何额外资源，只供扩展 content script 注入识别 tabId。
        'Content-Security-Policy': "default-src 'none'",
      })
      .end('<!doctype html><meta charset=utf-8><title>Re:Anchor</title>')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    // 绑定 127.0.0.1:0：仅限本机回环访问，并由操作系统自动分配可用端口。
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return { origin: 'http://127.0.0.1:' + port, close: () => server.close() }
}
