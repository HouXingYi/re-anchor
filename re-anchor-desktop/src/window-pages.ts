import { BrowserWindow, WebContentsView } from 'electron'
import { Page } from './browser'
import { BrowserProfile, partition } from './profile'
import { showSample, labView } from './lab'
import { compilePolicies } from './policies'
import { address, api, Emit, Input, Space } from './common'
import { storageScope } from './account'
import { RecentPages, type RecentPage } from './recent-pages'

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
  private closed = false
  private recent?: RecentPages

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
  location() {
    const page = this.pages.browse
    if (page && !page.wc.isDestroyed()) return { env: page.profile.env, url: page.wc.getURL() }
  }
  recentPage(env: string) {
    return (this.recent ??= new RecentPages(storageScope())).read(env)
  }

  useEnvironment(env: string) {
    this.bounds.visible = false
    if (this.pages.browse?.profile.env !== env) {
      this.pageRequest++
      this.remove('browse')
    }
    this.render()
  }

  private bookmarkAddress(url: string) {
    return url === this.origin + '/' ? 'http://127.0.0.1:4173/' : url
  }

  private remember(env: string, value: RecentPage) {
    try {
      const location = {
        url: address(this.bookmarkAddress(value.url)),
        title: value.title.slice(0, 160),
      }
      const recent = (this.recent ??= new RecentPages(storageScope()))
      recent.remember(env, location)
    } catch {
      // Browser error and internal pages do not represent a resumable location.
    }
  }

  resize({ x, y, width, height, visible }: Input) {
    if (![x, y, width, height].every((v) => Number.isSafeInteger(v) && v >= 0 && v < 50000))
      throw Error('页面范围无效')
    this.bounds = { x, y, width, height, visible: !!visible && width > 0 && height > 0 }
    this.render()
  }
  private render() {
    if (this.closed) return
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
    if (this.closed) throw Error('账号已切换')
    const request = ++this.pageRequest
    if (space === 'browse') this.recent ??= new RecentPages(storageScope())
    const old = this.pages[space]
    if (old?.profile.env === env) return old
    await api('/environments/' + env)
    if (request !== this.pageRequest) throw Error('工作区已切换')
    this.remove(space)
    const profile = await this.profile(env)
    if (request !== this.pageRequest || this.space !== space) throw Error('工作区已切换')
    const page = new Page(profile, (type, payload) => {
      if (this.pages[space] !== page) return
      if (type === 'view.visited') {
        if (space === 'browse') this.remember(env, payload as RecentPage)
        return
      }
      if (type === 'policy.observation') {
        this.record(payload)
        return
      }
      if (type === 'policy.status' ? space === 'browse' : this.space === space) {
        if (type === 'view.changed') {
          const state = payload as Input
          this.emit(type, { ...state, bookmarkUrl: this.bookmarkAddress(state.url) })
        } else {
          this.emit(type, payload)
        }
      }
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
    await api('/environments/' + env)
    if (this.closed) return
    if (this.pages.browse?.profile.env === env) throw Error('请先切换环境')
    await (this.recent ??= new RecentPages(storageScope())).clear(env)
    if (this.pages.healing?.profile.env === env) this.remove('healing')
    const profile = await this.profiles.get(env)
    this.profiles.delete(env)
    profile?.close()
    if (this.closed) return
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
        if (this.closed) return
        await api('/observations', 'POST', observation)
        if (this.closed) return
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
    this.closed = true
    this.pageRequest++
    this.refreshId++
    if (this.visible && !this.win.isDestroyed()) this.win.contentView.removeChildView(this.visible)
    this.visible = undefined
    this.remove('browse')
    this.remove('healing')
    clearTimeout(this.lastCheck)
    this.lab?.webContents.close()
    for (const profile of this.profiles.values())
      void profile.then((p) => p.close()).catch(() => {})
  }
}
