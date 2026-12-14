import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

export function availablePort(port) {
  return new Promise((resolve, reject) => {
    const socket = createServer()
    socket.once('error', () => reject(Error('端口 ' + port + ' 已占用，请先关闭旧实例。')))
    socket.listen(port, '127.0.0.1', () => {
      const { port: bound } = socket.address()
      socket.close(() => resolve(bound))
    })
  })
}

export class LocalProcesses {
  #children = new Set()

  start(cmd, args, cwd, env, visible = false) {
    const child = spawn(cmd, args, {
      cwd,
      stdio: 'inherit',
      windowsHide: !visible,
      env: { ...process.env, ...env },
    })
    this.#children.add(child)
    child.once('exit', () => this.#children.delete(child))
    child.once('error', (error) => {
      child.startError = error
    })
    return child
  }

  async run(...args) {
    const child = this.start(...args)
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => (code === 0 ? resolve() : reject(Error('进程退出码 ' + code))))
    })
  }

  stopAll() {
    for (const child of this.#children) if (child.exitCode === null) child.kill()
  }
}

export async function waitForService(child, port) {
  const url = 'http://127.0.0.1:' + port + '/health'
  const deadline = Date.now() + 48000
  while (Date.now() < deadline) {
    if (child.startError) throw child.startError
    if (child.exitCode !== null) throw Error('服务启动失败，请检查上方日志。端口 ' + port)
    const result = await fetch(url, { signal: AbortSignal.timeout(1200) }).catch(() => null)
    if (result?.ok) return result.json()
    await sleep(300)
  }
  throw Error('健康检查超时 ' + url)
}
