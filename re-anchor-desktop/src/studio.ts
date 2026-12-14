import { BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api, exposedPath, id, Input, root, Space } from './common'
import { WindowPages } from './window-pages'
import { scenarios } from './lab'
import { Replay } from './replay'

const captureCommands = new Set([
  'capture.start',
  'capture.stop',
  'capture.pick',
  'capture.cancel',
  'capture.snapshot',
  'matcher.block',
])
const workspaces = new Set<Space>(['browse', 'replay', 'testing'])
const heartbeatMs = 15000
const home = 'http://127.0.0.1:4173/'

export class Studio {
  readonly win: BrowserWindow
  readonly replay: Replay
  private readonly pages: WindowPages
  private readonly ui = join(root, 're-anchor-web', 'dist', 'index.html')
  private timer?: NodeJS.Timeout
  private closing = false

  constructor(
    readonly origin: string,
    hidden = false,
  ) {
    this.win = new BrowserWindow({
      width: 1480,
      height: 960,
      minWidth: 1024,
      minHeight: 700,
      autoHideMenuBar: true,
      backgroundColor: '#f5f7fa',
      show: !hidden,
      title: 'Re:Anchor',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        preload: join(__dirname, 'preload.js'),
      },
    })
    const wc = this.win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    const handler = async (e: Electron.IpcMainInvokeEvent, method: string, payload: Input) => {
      if (
        this.closing ||
        e.sender !== wc ||
        !e.senderFrame ||
        e.senderFrame !== wc.mainFrame ||
        e.senderFrame.url.split('#')[0] !== pathToFileURL(this.ui).href
      )
        throw Error('无法确认工作台来源')
      return this.dispatch(method, payload || {})
    }

    const send = this.emit.bind(this)
    this.pages = new WindowPages(this.win, origin, send)
    this.replay = new Replay((env) => this.pages.open(env, 'replay'), send)
    ipcMain.handle('studio:request', handler)
    this.win.on('closed', () => {
      this.closing = true
      clearInterval(this.timer)
      ipcMain.removeHandler('studio:request')
      this.pages.close()
    })
  }
  async start() {
    await this.win.loadFile(this.ui)
    this.timer = setInterval(() => this.poll(), heartbeatMs)
    this.poll()
  }
  private poll() {
    void this.replay.poll().catch((e) => this.emit('service.error', { message: e.message }))
  }
  private emit(type: string, payload: unknown) {
    if (!this.closing && !this.win.isDestroyed())
      this.win.webContents.send('studio:event', { type, payload })
  }

  private switchWorkspace(next: Space) {
    if (!workspaces.has(next)) throw Error('工作区不存在')
    const changed = next !== this.replay.space
    // The replay lease must allow the transition before detaching any active view.
    this.replay.set(next)
    this.pages.select(next)
    if (changed) this.poll()
  }

  async dispatch(method: string, payload: Input) {
    switch (method) {
      case 'api': {
        const verb = payload.method || 'GET'
        return api(exposedPath(payload.path, verb), verb, payload.body)
      }
      case 'workspace.set':
        return this.switchWorkspace(payload.workspace)
      case 'view.bounds':
        return this.pages.resize(payload)
      case 'environment.clear': {
        if (this.replay.busy) throw Error('请先停止回放')
        return this.pages.clearEnvironment(id(payload.envId))
      }
      case 'testing.list':
        return scenarios
    }
    if (method.startsWith('replay.')) return this.replay.command(method, payload)
    if (this.replay.space === 'testing') return this.pages.labCommand(method, payload)
    return this.pageCommand(method, payload)
  }

  private async pageCommand(method: string, payload: Input) {
    const browsing = this.replay.space === 'browse'
    if (browsing && method === 'view.navigate') {
      const page = await this.pages.open(id(payload.envId), 'browse')
      return page.navigate(payload.url === home ? this.origin + '/' : payload.url)
    }
    const page = this.pages.current()
    if (browsing) {
      if (method === 'view.back') return page.wc.navigationHistory.goBack()
      if (method === 'view.forward') return page.wc.navigationHistory.goForward()
      if (method === 'view.reload') return page.wc.reload()
      if (captureCommands.has(method)) return page.command(method, payload)
    }
    if (!this.replay.busy) {
      if (method === 'matcher.preview' || method === 'matcher.clear')
        return page.command(method, payload)
      if (!browsing && method === 'matcher.propose') {
        const { candidates } = await page.command(method, payload)
        return {
          candidates: candidates.map((item: Input) => preserveScope(payload.fingerprint, item)),
        }
      }
    }
    throw Error('当前工作区没有开放该操作')
  }
}

// Only selector hints may change. Keep the original scope, identity and exclusions.
function preserveScope(original: Input, candidate: Input) {
  const { css, signals } = candidate.fingerprint.target
  const target = { ...original.target, css, signals }
  return { ...candidate, fingerprint: { ...original, target } }
}
