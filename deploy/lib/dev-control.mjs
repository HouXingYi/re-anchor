import { createHash } from 'node:crypto'
import { createConnection, createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { root } from './paths.mjs'

export function controlPath(isolated, dir = root) {
  const key = createHash('sha256')
    .update(JSON.stringify([dir, userInfo().username, isolated]))
    .digest('hex')
    .slice(0, 24)
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\re-anchor-' + key
    : join(tmpdir(), 're-anchor-' + key + '.sock')
}

// No web-exposed control endpoint, PID files or shell commands. One request per connection.
export function listen(path, dispatch) {
  const server = createServer((socket) => {
    let message = ''
    socket.setTimeout(3000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('data', async (chunk) => {
      message += chunk
      if (message.length > 80) return socket.destroy()
      if (!message.endsWith('\n')) return
      socket.pause()
      socket.setTimeout(0)
      try {
        socket.end(JSON.stringify({ result: await dispatch(message.trim()) }))
      } catch (error) {
        socket.end(JSON.stringify({ error: error.message }))
      }
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve(server))
  })
}

export async function request(path, message) {
  const socket = createConnection(path)
  socket.setTimeout(120000, () => socket.destroy(Error('开发控制命令超时')))
  socket.write(message + '\n')
  let data = ''
  try {
    for await (const chunk of socket) data += chunk
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') return
    throw error
  }
  const response = JSON.parse(data)
  if (response.error) throw Error(response.error)
  return response.result
}
