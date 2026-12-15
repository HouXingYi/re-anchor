import { BrowserWindow, WebContentsView } from 'electron'
import { Page } from './browser'
import { BrowserProfile, partition } from './profile'
import { showSample, labView } from './lab'
import { compilePolicies } from './policies'
import { api, Emit, Input, Space } from './common'

type BusinessSpace = 'browse' | 'healing'
function browserSpace(space: Space): space is BusinessSpace {
  return space === 'browse' || space === 'healing'
}

// Only the active view is attached to the native window. The hidden operator page keeps its state.
export class WindowPages {
  private space: Space = 'browse'
  private readonly profiles = new Map<string, Promise<BrowserProfile>>()
  private readonly pages: Partial<Record<BusinessSpace, Page>> = {}
  private lab?: WebContentsView
  private refreshId = 0
  private pageRequest = 0
  private observationQueue = Promise.resolve()
  private lastCheck?: NodeJS.Timeout
  private bounds = { x: 0, y: 0, width: 0, height: 0, visible: false }
  private visible?: WebContentsView

  constructor(
    private win: BrowserWindow,
    private origin: string,
    private emit: Emit,
  ) {}

  select(next: Space) {
    if (this.space !== next) this.bounds.visible = false
    if (this.space !== next) {
      this.pageRequest++
      if (browserSpace(this.space)) {
        const page = this.pages[this.space]
        if (page)
          for (const method of ['capture.cancel', 'matcher.clear'])
            void page.command(method).catch(() => {})
      }
      this.space = next
      this.hideSample()
      if (next !== 'healing') this.remove('healing')
    }
    this.render()
    if (browserSpace(next)) this.pages[next]?.changed()
  }
  async resetPreview(method: string, payload: Input) {
    if (browserSpace(this.space)) await this.pages[this.space]?.command(method, payload)
  }
  current(): Page {
    const page = browserSpace(this.space) ? this.pages[this.space] : undefined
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
    const view = this.lab ?? (browserSpace(space) ? this.pages[space]?.view : undefined)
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
    const request = ++this.pageRequest
    const old = this.pages[space]
    if (old?.profile.env === env) return old
    this.remove(space)
    const profile = await this.profile(env)
    if (request !== this.pageRequest || this.space !== space) throw Error('工作区已切换')
    const page = new Page(profile, (type, payload) => {
      if (this.pages[space] !== page) return
      if (type === 'policy.observation') {
        this.record(payload)
        return
      }
      if (type === 'policy.status' ? space === 'browse' : this.space === space)
        this.emit(type, payload)
    })
    try {
      await page.bind(this.origin)
      if (this.win.isDestroyed() || this.space !== space || request !== this.pageRequest)
        throw Error('工作区已切换')
      this.pages[space] = page
      if (space === 'browse') await this.syncPolicies()
      this.render()
      return page
    } catch (error) {
      if (this.pages[space] === page) delete this.pages[space]
      page.close()
      throw error
    }
  }

  async clearEnvironment(env: string) {
    if (this.pages.browse?.profile.env === env) throw Error('请先切换环境')
    if (this.pages.healing?.profile.env === env) this.remove('healing')
    const profile = await this.profiles.get(env)
    this.profiles.delete(env)
    profile?.close()
    const storage = partition(env)
    await storage.clearStorageData()
    await storage.clearCache()
    await storage.clearAuthCache()
    await storage.closeAllConnections()
  }

  async syncPolicies() {
    const page = this.pages.browse
    if (!page) return
    const seq = ++this.refreshId
    const state = await api('/studio?envId=' + page.profile.env)
    if (seq === this.refreshId && this.pages.browse === page) page.policies(compilePolicies(state))
  }

  private record(observation: unknown) {
    // Preserve display order across fast modal opens. Navigation and element matching never wait on HTTP.
    this.observationQueue = this.observationQueue
      .then(async () => {
        await api('/observations', 'POST', observation)
        clearTimeout(this.lastCheck)
        this.lastCheck = setTimeout(() => this.emit('health.changed', {}), 220)
      })
      .catch((error) => this.emit('service.error', { message: error.message }))
  }

  async showSample(input: Input) {
    this.hideSample()
    const view = labView(this.origin)
    this.lab = view
    this.render()
    try {
      await showSample(view.webContents, this.origin, input)
    } catch (e) {
      if (this.lab === view) this.hideSample()
      throw e
    }
  }
  marked(): Promise<string[]> {
    const wc = this.lab?.webContents
    if (!wc || wc.isDestroyed() || wc.getURL() !== this.origin + '/empty')
      throw Error('请先打开静态样本')
    return wc.executeJavaScript('window.readMarked()')
  }
  hideSample() {
    const view = this.lab
    this.lab = undefined
    this.render()
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
  }

  close() {
    clearTimeout(this.lastCheck)
    this.lab?.webContents.close()
    for (const profile of this.profiles.values())
      void profile.then((p) => p.close()).catch(() => {})
  }
}
