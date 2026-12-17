import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

// An HTTP document lets the content script report its actual Chromium tab ID.
export async function startHandshake() {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || !/^\/handshake\?nonce=[\w-]+$/.test(request.url ?? '')) {
      response.writeHead(404).end()
      return
    }
    response
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'",
      })
      .end('<!doctype html><meta charset=utf-8><title>Re:Anchor</title>')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return { origin: 'http://127.0.0.1:' + port, close: () => server.close() }
}
