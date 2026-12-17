/**
 * 本文件职责：
 * `@re-anchor/testing` 的 Node 侧主入口与统一导出总汇，提供多端口本地 HTTP 合成测试站点服务 `startFixtures`，
 * 并对外转发标准验证场景（`scenarios`、`baseline`）与无点选盲测数据集（`blindCases`）。
 *
 * 在本地验证/回归测试中的作用：
 * 为 Playwright 单元测试、桌面端集成测试与本地手动调试启动回环测试服务：
 * - 同时监听三层独立回环端口以模拟真实跨源（Cross-Origin）与跨站（`127.0.0.1` vs `localhost`）iframe 嵌套；
 * - 提供 `/empty` 冻结容器、`/blind` 盲测页面、`/navigation` 跳转测试页与 `/handshake` 空握手续页；
 * - 施加严格 CSP 响应头，防止静态快照或测试页面触发非预期外链请求与内联脚本执行。
 */
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blindCases } from './blind'
export { blindCases }
import style from './browser/fixture.css'
export { scenarios, baseline } from './server/scenarios'

// iframe 嵌套层数：共启动 `frameDepth + 1`（3 个）独立端口的 HTTP 服务，层号分别为 0、1、2。
const frameDepth = 2

// 严格的内容安全策略：仅允许同源脚本、内联样式与本地回环 iframe，禁止表单提交和外部资源加载。
const headers = {
  'content-type': 'text/html;charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; form-action 'none'; base-uri 'none'",
}

/**
 * 根据请求路径与当前服务所在 iframe 层级生成对应的 `<body>` HTML 片段。
 *
 * 路由说明：
 * - `/handshake`：空内容页，供桌面端与浏览器扩展完成连接握手；
 * - `/empty`：仅加载 `/runner.js` 的空白隔离容器，用于挂载静态快照与冻结 HTML；
 * - `/site-frame`：仅顶层（layer 0）有效，通过 `localhost` 嵌套跨站 iframe（Chromium 将其视为不同站点）；
 * - `/frame`：非最底层时继续嵌套下一层回环端口的同主机跨源 iframe，最底层渲染带双层 Shadow DOM 的商品页；
 * - `/`、`/navigation`、`/orders`：加载 `/fixture.js`，若带有 `?test` 查询参数则额外加载 `/runner.js`。
 *
 * @param url - 当前请求解析后的 URL 对象。
 * @param layer - 当前 HTTP 服务所处的嵌套层级（`0` 为顶层，`frameDepth` 为最内层）。
 * @param origins - 所有层级服务已绑定的 `http://127.0.0.1:<port>` 来源数组。
 * @returns 渲染到 `<body>` 内的 HTML 字符串；未知路由返回 `undefined` 以触发 404。
 */
function pageBody(url: URL, layer: number, origins: string[]) {
  switch (url.pathname) {
    case '/handshake':
      return ''
    case '/empty':
      return '<script src="/runner.js"></script>'
    case '/site-frame':
      // `localhost` 与 `127.0.0.1` 在 Chromium 中属于不同站点（Cross-Site），而不仅是不同端口。
      if (layer !== 0) return
      return `<iframe title="跨站子页面" id="level0" width="99%" height="980" src="${origins[1].replace('127.0.0.1', 'localhost')}/frame?ready=1&shadow=1"></iframe>`
    case '/frame':
      if (layer < frameDepth) {
        return `<iframe title="子页面" id="level${layer}" width="99%" height="980" src="${origins[layer + 1]}/frame?ready=1&shadow=1"></iframe>`
      }
      break
    case '/':
    case '/navigation':
    case '/orders':
      break
    default:
      return undefined
  }
  return (
    '<script defer src="/fixture.js"></script>' +
    (url.searchParams.has('test') ? '<script defer src="/runner.js"></script>' : '')
  )
}

/**
 * 创建单层合成测试站点 HTTP 服务器实例。
 * 依次处理静态打包脚本（`/fixture.js`、`/runner.js`）、盲测页面（`/blind?id=...`）和标准合成页面路由。
 *
 * @param layer - 当前服务所属的嵌套层级索引。
 * @param origins - 共享的各层服务来源列表（启动完成后填充完毕）。
 * @param scripts - 预读入内存的浏览器端打包脚本缓冲区映射表。
 * @returns Node 原生 `http.Server` 实例。
 */
function fixtureServer(layer: number, origins: string[], scripts: Map<string, Buffer>) {
  return createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    const script = scripts.get(url.pathname)
    if (script)
      return response
        .writeHead(200, { 'content-type': 'application/javascript;charset=utf-8' })
        .end(script)
    if (url.pathname === '/blind') {
      const spec = blindCases.find((s) => s.id === url.searchParams.get('id'))
      if (!spec) return response.writeHead(404).end()
      // 盲测页只注入 `/runner.js` 以暴露 `indexBlind`/`scoreBlind`，绝不暴露用例预期答案。
      return response
        .writeHead(200, headers)
        .end(spec.html.replace('</body>', '<script src="/runner.js"></script></body>'))
    }
    const html = pageBody(url, layer, origins)
    if (html === undefined) return response.writeHead(404).end()
    response.writeHead(200, headers)
    response.end(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>北岸履约中心</title><style>${style}</style><body>${html}</body></html>`,
    )
  })
}

/**
 * 启动合成测试站点多端口回环服务集群。
 * 顶层（layer 0）监听传入的 `port`（测试中通常传 `0` 以分配随机空闲端口），其余子层均自动分配随机端口。
 *
 * @param port - 顶层站点监听端口，默认为 `4173`。
 * @returns 包含顶层地址 `origin`、全部层级地址数组 `origins` 以及回收全部连接与端口的 `close()` 方法。
 */
export async function startFixtures(port = 4173) {
  const servers: Server[] = []
  const origins: string[] = []
  // 启动前一次性从 `dist/` 读取浏览器脚本缓存，减少测试高频访问时的磁盘 IO。
  const scripts = new Map(
    ['/fixture.js', '/runner.js'].map((path) => [path, readFileSync(join(__dirname, path))]),
  )
  const close = () => {
    for (const server of servers) {
      server.closeAllConnections()
      server.close()
    }
  }
  try {
    // 每层单独监听回环端口，构造真实跨源文档。
    for (let layer = 0; layer <= frameDepth; layer++) {
      const server = fixtureServer(layer, origins, scripts)
      servers.push(server)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(layer === 0 ? port : 0, '127.0.0.1', resolve)
      })
      const address = server.address() as { port: number }
      origins.push('http://127.0.0.1:' + address.port)
    }
    return { origin: origins[0], origins, close }
  } catch (error) {
    // 任一层监听失败时立即回收已启动端口，避免测试进程泄露监听句柄。
    close()
    throw error
  }
}

// 支持通过 `node dist/index.cjs` 或 `pnpm fixtures` 直接作为本地独立演示站点启动。
if (require.main === module)
  startFixtures(Number(process.env.PORT ?? 4173)).then(({ origin }) =>
    console.log('履约测试站点 ' + origin),
  )
