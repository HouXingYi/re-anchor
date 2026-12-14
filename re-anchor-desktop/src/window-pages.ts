import { BrowserWindow, WebContentsView } from 'electron'
import { Page } from './browser'
import { BrowserProfile, partition } from './profile'
import { caseUrl, runCases } from './lab'
import { Emit, Input, Space } from './common'

type BusinessSpace = Exclude<Space, 'testing'>

// Only the active view is attached to the native window. The hidden operator page keeps its state.
export class WindowPages {
  private space: Space = 'browse'
  private readonly profiles = new Map<string, Promise<BrowserProfile>>()
  private readonly pages: Partial<Record<BusinessSpace, Page>> = {}
  private lab?: WebContentsView
  private bounds = { x: 0, y: 0, width: 0, height: 0, visible: false }
  private visible?: WebContentsView

  constructor(
    private win: BrowserWindow,
    private origin: string,
    private emit: Emit,
  ) {}

  select(next: Space) {
    if (this.space !== next) this.bounds.visible = false
    this.space = next
    if (next !== 'replay') this.remove('replay')
    this.render()
    if (next !== 'testing') this.pages[next]?.changed()
  }

  current(): Page {
    const page = this.space === 'testing' ? undefined : this.pages[this.space]
    if (!page) throw Error('请先打开页面')
    return page
  }

  resize({ x, y, width, height, visible }: Input) {
    if (![x, y, width, height].every((v) => Number.isSafeInteger(v) && v >= 0 && v < 50000))
      throw Error('页面范围无效')
    this.bounds = { x, y, width, height, visible: !!visible && width > 0 && height > 0 }
    this.render()
  }
  private render() {
    const space = this.space
    const view = space === 'testing' ? this.lab : this.pages[space]?.view
    if (this.visible && this.visible !== view) {
      this.win.contentView.removeChildView(this.visible)
      this.visible = undefined
    }
    if (!view || view.webContents.isDestroyed()) return
    if (!this.visible) {
      this.win.contentView.addChildView(view)
      this.visible = view
    }
    const { x, y, width, height, visible } = this.bounds
    const [w, h] = this.win.getContentSize()
    view.setVisible(visible && x < w && y < h)
    if (visible && x < w && y < h)
      view.setBounds({ x, y, width: Math.min(width, w - x), height: Math.min(height, h - y) })
  }

  private remove(space: BusinessSpace) {
    const old = this.pages[space]
    if (!old) return
    delete this.pages[space]
    this.render()
    old.close()
  }

  private profile(env: string) {
    const existing = this.profiles.get(env)
    if (existing) return existing
    const instance = new BrowserProfile(env)
    const pending = instance.open().catch((error) => {
      this.profiles.delete(env)
      instance.close()
      throw error
    })
    this.profiles.set(env, pending)
    return pending
  }

  async open(env: string, space: BusinessSpace) {
    const old = this.pages[space]
    if (space === 'browse' && old?.profile.env === env) return old
    this.remove(space)
    const page = new Page(await this.profile(env), space === 'replay', (type, payload) => {
      if (this.space === space && this.pages[space] === page) this.emit(type, payload)
    })
    try {
      await page.bind(this.origin)
      if (this.win.isDestroyed() || this.space !== space) throw Error('工作区已切换')
      this.pages[space] = page
      this.render()
      return page
    } catch (error) {
      page.close()
      throw error
    }
  }

  async clearEnvironment(env: string) {
    if (this.pages.browse?.profile.env === env) throw Error('请先切换环境')
    if (this.pages.replay?.profile.env === env) this.remove('replay')
    const profile = await this.profiles.get(env)
    this.profiles.delete(env)
    profile?.close()
    const storage = partition(env)
    await storage.clearStorageData()
    await storage.clearCache()
    await storage.clearAuthCache()
    await storage.closeAllConnections()
  }

  async labCommand(method: string, payload: Input) {
    if (method === 'testing.run') return runCases(this.origin, payload)
    if (method === 'testing.close') {
      const old = this.lab
      this.lab = undefined
      this.render()
      old?.webContents.close()
      return
    }
    if (method !== 'testing.open') throw Error('测试区禁止操作业务页面')
    if (!this.lab) {
      this.lab = new WebContentsView({
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'lab',
        },
      })
      this.lab.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      this.lab.webContents.on('will-navigate', (event) => event.preventDefault())
    }
    this.render()
    await this.lab.webContents.loadURL(caseUrl(this.origin, payload.fixture))
  }

  close() {
    this.lab?.webContents.close()
    for (const profile of this.profiles.values())
      void profile.then((p) => p.close()).catch(() => {})
  }
}
