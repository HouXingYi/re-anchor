import { traces } from './ai-traces'
import { blindList, runBlind } from './blind'
import { assist } from './configure'
import type { ConfigInput } from '../../contracts/policy'
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api, exposedPath, id, Input, root, Space } from './common'
import { taskbarDetails } from './taskbar'
import { WindowPages } from './window-pages'
import { scenarios, runLab } from './lab'

const captureCommands = new Set([
  'matcher.preview',
  'matcher.previewGroup',
  'capture.layer',
  'capture.hint',
  'matcher.clear',
  'matcher.propose',
  'capture.pick',
  'capture.cancel',
  'capture.snapshot',
  'matcher.block',
])
const workspaces = new Set<Space>(['browse', 'policies', 'healing', 'testing'])
const home = 'http://127.0.0.1:4173/'

export class Studio {
  readonly win: BrowserWindow
  private space: Space = 'browse'
  private readonly pages: WindowPages
  private readonly ui = join(root, 're-anchor-web', 'dist', 'index.html')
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
      show: false,
      title: 'Re:Anchor',
      icon: join(root, 're-anchor-web', 'dist', 're-anchor.png'),
      webPreferences: {
        sandbox: true,
        backgroundThrottling: !hidden,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        preload: join(__dirname, 'preload.js'),
      },
    })
    if (process.platform === 'win32') {
      this.win.setAppDetails(
        taskbarDetails(
          join(root, 're-anchor-web', 'dist', 're-anchor.ico'),
          app.getPath('userData'),
          process.execPath,
          app.isPackaged ? undefined : app.getAppPath(),
        ),
      )
    }
    if (!hidden) this.win.show()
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
    ipcMain.handle('studio:request', handler)
    this.win.on('closed', () => {
      this.closing = true
      ipcMain.removeHandler('studio:request')
      this.pages.close()
    })
  }
  async start() {
    await this.win.loadFile(this.ui)
  }
  private emit(type: string, payload: unknown) {
    if (!this.closing && !this.win.isDestroyed())
      this.win.webContents.send('studio:event', { type, payload })
  }

  private switchWorkspace(next: Space) {
    if (!workspaces.has(next)) throw Error('工作区不存在')
    this.space = next
    this.pages.select(next)
  }

  async dispatch(method: string, payload: Input) {
    switch (method) {
      case 'ai.logs':
        return traces.list()
      case 'ai.clear':
        return traces.clear()
      case 'ai.review':
        return traces.review(id(payload.id), payload.verdict, payload.reason)
      case 'api': {
        const verb = payload.method || 'GET'
        const path = exposedPath(payload.path, verb)
        const result = await api(path, verb, payload.body)
        if (verb !== 'GET' && /^\/(policies|rules|targets|captures)(?:\/|$)/.test(path)) {
          await this.pages
            .syncPolicies()
            .catch((e) =>
              this.emit('service.error', { message: '数据已保存，刷新屏蔽规则失败。' + e.message }),
            )
        }
        return result
      }
      case 'workspace.set':
        return this.switchWorkspace(payload.workspace)
      case 'view.bounds':
        return this.pages.resize(payload)
      case 'environment.clear':
        return this.pages.clearEnvironment(id(payload.envId))
      case 'testing.blindList':
        return blindList
      case 'testing.blind': {
        if (this.space !== 'testing') throw Error('请在测试实验室中运行')
        return runBlind(this.origin, id(payload.id), payload.live === true)
      }
      case 'testing.list':
        return scenarios
      case 'testing.show':
      case 'snapshot.show':
        return this.pages.showSample(payload)
      case 'snapshot.marked':
        return this.pages.marked()
      case 'testing.hide':
      case 'snapshot.hide':
        return this.pages.hideSample()
      case 'testing.run':
      case 'testing.ai':
        return runLab(this.origin, payload, method === 'testing.ai')
    }
    if (
      method === 'matcher.clear' ||
      method === 'capture.cancel' ||
      (method === 'matcher.block' && !payload.enabled)
    ) {
      return this.pages.resetPreview(method, payload)
    }
    if (this.space !== 'browse' && this.space !== 'healing') throw Error('请先切换至浏览或修复页面')
    if (method === 'view.navigate') {
      const page = await this.pages.open(id(payload.envId), this.space)
      return page.navigate(payload.url === home ? this.origin + '/' : payload.url)
    }
    const page = this.pages.current()
    if (method === 'view.back') return page.wc.navigationHistory.goBack()
    if (method === 'view.forward') return page.wc.navigationHistory.goForward()
    if (method === 'view.reload') return page.wc.reload()
    if (method === 'capture.choose' && this.space === 'browse') {
      if (payload.url !== page.wc.getURL()) throw Error('页面已变化，请重新描述目标。')
      const name = String(payload.label).trim().slice(0, 80)
      return page.command('capture.resolve', {
        groups: [{ name, ids: [id(payload.id)] }],
        intent: name,
      })
    }
    if (method === 'capture.assist' && this.space === 'browse')
      return assist(
        page,
        payload as ConfigInput,
        () => this.space === 'browse' && this.pages.current() === page,
      )
    if (captureCommands.has(method)) {
      for (const fp of payload.fingerprints || [payload.fingerprint]) {
        if (!fp?.scope) continue
        fp.scope = {
          ...fp.scope,
          origin: new URL(page.wc.getURL()).origin,
          pathPrefix: '/',
        }
      }
      return page.command(method, payload)
    }
    throw Error('当前工作区没有开放该操作')
  }
}
