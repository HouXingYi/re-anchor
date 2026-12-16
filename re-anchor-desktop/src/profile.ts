import { BrowserWindow, ipcMain, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { id, Input, root, until } from './common'
import { storageScope } from './account'

import type { Outbound, Route } from '../../contracts/relay'
type DocumentRoute = Extract<Outbound, { kind: 'hello' }>
type PendingRequest = {
  route: Route
  resolve: (data: Input) => void
  reject: (error: Error) => void
}

interface ConnectedPage {
  tab?: number
  sync(route: Route): void
  onEvent(type: string, payload: unknown): void
  close(): void
}

export const sandbox = {
  sandbox: true,
  nodeIntegration: false,
  contextIsolation: true,
  webSecurity: true,
}
const routeKey = (message: Route) => message.tab + '/' + message.frame
export const partition = (env: string) =>
  session.fromPartition('persist:ra-' + (storageScope() ? storageScope() + '-' : '') + id(env))
export const log = (...values: unknown[]) => {
  if (process.argv.includes('--ra-smoke')) console.log(...values)
}

export class BrowserProfile {
  private relay!: BrowserWindow
  private ready = false
  readonly routes = new Map<string, DocumentRoute>()
  private pending = new Map<string, PendingRequest>()
  private views = new Set<ConnectedPage>()
  readonly session: Electron.Session
  constructor(readonly env: string) {
    this.session = partition(env)
    this.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    this.session.setPermissionCheckHandler(() => false)
  }
  async open() {
    const folder = join(root, 're-anchor-extension', 'dist')
    const loader = this.session.extensions
    const ext =
      loader.getAllExtensions().find((x) => x.path === folder) ||
      (await loader.loadExtension(folder))
    const relay = new BrowserWindow({
      show: false,
      webPreferences: {
        ...sandbox,
        session: this.session,
        preload: join(__dirname, 'relay-preload.js'),
        backgroundThrottling: false,
      },
    })
    this.relay = relay
    relay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    relay.webContents.on('will-navigate', (e) => e.preventDefault())
    relay.webContents.on('console-message', ({ message }) => log('中继', message))
    const url = 'chrome-extension://' + ext.id + '/relay.html'
    const listener = (e: Electron.IpcMainEvent, message: Outbound) => {
      if (
        relay.isDestroyed() ||
        e.sender !== relay.webContents ||
        !e.senderFrame ||
        e.senderFrame !== relay.webContents.mainFrame ||
        e.senderFrame.url !== url ||
        !message
      )
        return
      this.receive(message)
    }
    ipcMain.on('relay:report', listener)
    relay.on('closed', () => ipcMain.removeListener('relay:report', listener))
    await relay.loadURL(url)
    await until(() => this.ready || undefined, 5000, '内置扩展中继未就绪')
    return this
  }
  attach(page: ConnectedPage) {
    this.views.add(page)
  }
  detach(page: ConnectedPage) {
    this.views.delete(page)
  }
  private receive(message: Outbound) {
    if (message.kind === 'ready') {
      this.ready = true
      return
    }
    if (
      !Number.isInteger(message.tab) ||
      !Number.isInteger(message.frame) ||
      !message.documentEpoch
    )
      return
    const key = routeKey(message)
    if (message.kind === 'hello') {
      this.routes.set(key, message)
      log('连接文档', key, message.url)
      for (const page of this.views) if (page.tab === message.tab) page.sync(message)
      return
    }
    if (this.routes.get(key)?.documentEpoch !== message.documentEpoch) return
    if (message.kind === 'gone') this.routes.delete(key)
    if (message.kind === 'event')
      for (const page of this.views)
        if (page.tab === message.tab) page.onEvent(message.type, message.payload)
    // A navigation can invalidate a request even when tab and frame are reused.
    if (message.kind === 'result') {
      const pending = this.pending.get(message.requestId)
      if (
        !pending ||
        routeKey(pending.route) !== key ||
        pending.route.documentEpoch !== message.documentEpoch
      )
        return
      message.ok
        ? pending.resolve(message.value as Input)
        : pending.reject(Error(message.error || '扩展没有完成命令'))
    }
  }
  async send(route: Route, method: string, payload: Input = {}): Promise<Input> {
    if (this.routes.get(routeKey(route))?.documentEpoch !== route.documentEpoch)
      throw Error('文档已变更')
    const requestId = randomUUID()
    const { tab, frame, documentEpoch } = route
    let timer: NodeJS.Timeout | undefined
    try {
      return await new Promise<Input>((resolve, reject) => {
        this.pending.set(requestId, { route, resolve, reject })
        timer = setTimeout(() => reject(Error('扩展响应超时 ' + method)), 6500)
        this.relay.webContents.send('relay:command', {
          kind: 'command',
          requestId,
          tab,
          frame,
          documentEpoch,
          method,
          payload,
        })
      })
    } finally {
      clearTimeout(timer)
      this.pending.delete(requestId)
    }
  }
  close() {
    for (const page of this.views) page.close()
    for (const pending of this.pending.values()) pending.reject(Error('浏览器环境已关闭'))
    if (this.relay && !this.relay.isDestroyed()) this.relay.destroy()
  }
}
