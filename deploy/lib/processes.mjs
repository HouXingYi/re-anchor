import { spawn, spawnSync } from 'node:child_process'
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
  #closed = false

  constructor(privateGroups = false) {
    this.privateGroups = privateGroups && process.platform !== 'win32'
  }

  start(cmd, args, cwd, env, visible = false) {
    if (this.#closed) throw Error('进程管理器已关闭')
    const child = spawn(cmd, args, {
      cwd,
      detached: this.privateGroups,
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

  stop(child) {
    // Only a live child handle from this instance can terminate a process tree.
    if (!this.#children.has(child) || !child.pid || child.exitCode !== null || child.signalCode)
      return
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
      })
      if (result.status === 0) return
    } else if (this.privateGroups) {
      try {
        process.kill(-child.pid)
        return
      } catch {
        // The group may already be gone.
      }
    }
    child.kill()
  }

  stopAll() {
    this.#closed = true
    for (const child of this.#children) this.stop(child)
  }
}

export async function waitForService(child, port) {
  const url = 'http://127.0.0.1:' + port + '/health'
  const deadline = Date.now() + 48000
  while (Date.now() < deadline) {
    if (child.startError) throw child.startError
    if (child.exitCode !== null || child.signalCode)
      throw Error('服务启动失败，请检查上方日志。端口 ' + port)
    const result = await fetch(url, { signal: AbortSignal.timeout(1200) }).catch(() => null)
    if (result?.ok) return result.json()
    await sleep(300)
  }
  throw Error('健康检查超时 ' + url)
}
