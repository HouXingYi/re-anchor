import { BrowserWindow, WebContentsView } from 'electron'
import { Page } from './browser'
import { BrowserProfile } from './profile'
import { compilePolicies } from './policies'
import { address, api, Emit, Input, Space } from './common'
import { storageScope } from './account'
import { RecentPages, type RecentPage } from './recent-pages'

// Keep the browsing view alive while showing the strategy workbench.
export class WindowPages {
  private space: Space = 'browse'
  private readonly profiles = new Map<string, Promise<BrowserProfile>>()
  private page?: Page
  private refreshId = 0
  private pageRequest = 0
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
    if (next !== this.space) {
      this.bounds.visible = false
      this.pageRequest++
      if (this.space === 'browse' && this.page)
        for (const method of ['capture.cancel', 'matcher.clear'])
          void this.page.command(method).catch(() => {})
      this.space = next
    }
    this.render()
    if (next === 'browse') this.page?.changed()
  }

  async resetPreview(method: string, payload: Input) {
    if (this.space === 'browse') await this.page?.command(method, payload)
  }

  current(): Page {
    if (this.space !== 'browse' || !this.page) throw Error('请先打开页面')
    return this.page
  }

  location() {
    const page = this.page
    if (page && !page.wc.isDestroyed()) return { env: page.profile.env, url: page.wc.getURL() }
  }

  recentPage(env: string) {
    return (this.recent ??= new RecentPages(storageScope())).read(env)
  }

  useEnvironment(env: string) {
    this.bounds.visible = false
    if (this.page?.profile.env !== env) {
      this.pageRequest++
      this.remove()
    }
    this.render()
  }

  private remember(env: string, value: RecentPage) {
    try {
      const location = { url: address(value.url), title: value.title.slice(0, 160) }
      const recent = (this.recent ??= new RecentPages(storageScope()))
      recent.remember(env, location)
    } catch {
      // Browser errors and internal pages do not represent a resumable location.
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
    const view = this.space === 'browse' ? this.page?.view : undefined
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

  private remove() {
    const old = this.page
    this.page = undefined
    this.render()
    old?.close()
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

  async open(env: string) {
    if (this.closed) throw Error('账号已切换')
    const request = ++this.pageRequest
    this.recent ??= new RecentPages(storageScope())
    if (this.page?.profile.env === env) return this.page
    await api('/workspace/' + env)
    if (request !== this.pageRequest) throw Error('工作区已切换')
    this.remove()
    const profile = await this.profile(env)
    if (request !== this.pageRequest || this.space !== 'browse') throw Error('工作区已切换')
    const page = new Page(profile, (type, payload) => {
      if (this.page !== page) return
      if (type === 'view.visited') {
        this.remember(env, payload as RecentPage)
        return
      }
      if (type === 'policy.status' || this.space === 'browse') this.emit(type, payload)
    })
    try {
      await page.bind(this.origin)
      if (this.win.isDestroyed() || this.space !== 'browse' || request !== this.pageRequest)
        throw Error('工作区已切换')
      this.page = page
      await this.syncPolicies()
      this.render()
      return page
    } catch (error) {
      if (this.page === page) this.remove()
      else page.close()
      throw error
    }
  }

  async syncPolicies() {
    const page = this.page
    if (!page) return
    const seq = ++this.refreshId
    const state = await api('/studio?envId=' + page.profile.env)
    if (seq === this.refreshId && this.page === page) page.policies(compilePolicies(state))
  }

  close() {
    this.closed = true
    this.pageRequest++
    this.refreshId++
    if (this.visible && !this.win.isDestroyed()) this.win.contentView.removeChildView(this.visible)
    this.visible = undefined
    this.remove()
    for (const profile of this.profiles.values())
      void profile.then((p) => p.close()).catch(() => {})
  }
}
