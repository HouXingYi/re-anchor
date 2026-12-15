import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blindCases } from './blind'
export { blindCases }
import style from './fixture.css'
export { scenarios, baseline } from './scenarios'

const frameDepth = 2
const headers = {
  'content-type': 'text/html;charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; form-action 'none'; base-uri 'none'",
}

function pageBody(url: URL, layer: number, origins: string[]) {
  switch (url.pathname) {
    case '/handshake':
      return ''
    case '/empty':
      return '<script src="/runner.js"></script>'
    case '/site-frame':
      // localhost and 127.0.0.1 are distinct Chromium sites, not just different ports.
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

export async function startFixtures(port = 4173) {
  const servers: Server[] = []
  const origins: string[] = []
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
    close()
    throw error
  }
}

if (require.main === module)
  startFixtures(Number(process.env.PORT ?? 4173)).then(({ origin }) =>
    console.log('履约测试站点 ' + origin),
  )
