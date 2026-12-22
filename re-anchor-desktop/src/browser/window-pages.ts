/**
 * @file 窗口原生浏览视图编排与坐标同步模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 管理挂载在工作台主窗口上的原生 `WebContentsView`：根据 React 渲染层上报的容器矩形（`view.bounds`）同步位置、尺寸与显隐，
 *    并在窗口尺寸变化时自动裁剪超出客户区边界的宽高。
 * 2. 管理同一环境的多个独立标签页，始终只挂载活跃标签页的原生视图；切换空间或标签页时保留各页浏览上下文。
 * 3. 按工作区环境 ID 复用隔离的 `BrowserProfile`，隔离各页扩展事件、策略同步及异步采集操作。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（直接操作 `BrowserWindow.contentView` 子视图层级）。
 * - 上游调用方：`app/studio.ts`（每个已登录会话持有一个 `WindowPages` 实例，登出或过期时整套销毁重建）。
 * - 下游依赖：`browser/browser.ts`（`Page`）、`browser/profile.ts`（`BrowserProfile`）、`browser/recent-pages.ts`（最近浏览记录）、
 *   `app/policies.ts`（`compilePolicies`）、`app/account.ts`（`storageScope`）、`shared/common.ts`（`api`、`address`）。
 */
import { BrowserWindow, WebContentsView, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { Page } from './browser'
import type { Link } from './navigation'
import { BrowserProfile } from './profile'
import { compilePolicies } from '../app/policies'
import { address, api, Emit, Input, Space } from '../shared/common'
import { asUser, storageScope } from '../app/account'
import { RecentPages, type RecentPage } from './recent-pages'

type ViewBounds = {
  x: number
  y: number
  width: number
  height: number
  visible: boolean
}

const emptyBounds = (): ViewBounds => ({ x: 0, y: 0, width: 0, height: 0, visible: false })

function checkedBounds({ x, y, width, height, visible }: Input): ViewBounds {
  if (![x, y, width, height].every((v) => Number.isSafeInteger(v) && v >= 0 && v < 50000))
    throw Error('页面范围无效')
  return { x, y, width, height, visible: !!visible && width > 0 && height > 0 }
}

type DevTools = {
  tabId: string
  view: WebContentsView
  contents: WebContents
  target: WebContents
  onClosed: () => void
}

type TabState = {
  id: string
  url: string
  title?: string
  blocked?: string
  blockedPolicyId?: string
  bookmarkUrl?: string
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
}

type BrowserTab = {
  env: string
  state: TabState
  page?: Page
  connecting?: Page
  opening?: Promise<Page>
  cleanup?: Promise<void>
  navigationRequest: number
  hits: Input
}

/** 截取拖动前的原生视图，截图不可用时仍允许正常调整分栏。 */
async function frozenImage(view?: WebContentsView) {
  if (!view?.getVisible() || view.webContents.isDestroyed()) return
  try {
    const image = await view.webContents.capturePage(undefined, { stayHidden: true })
    if (!image.isEmpty()) return 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
  } catch {
    // 页面可能在截图期间导航、关闭或尚未绘制。
  }
}

/**
 * 工作台主窗口下的原生浏览视图管理器。
 * 切换到「访问策略」工作区时仅将原生视图从窗口内容区摘除，同时保留浏览会话存活以便随时切回。
 */
export class WindowPages {
  private space: Space = 'browse'
  /** 按工作区环境 ID 缓存已开启的隔离浏览器环境 Promise，避免重复加载扩展与中继页。 */
  private readonly profiles = new Map<string, Promise<BrowserProfile>>()
  private environment?: string
  private readonly tabs = new Map<string, BrowserTab>()
  private activeId?: string
  /** 即使 A→B→A，先前发起的采集响应也不能采纳到新一轮激活。 */
  private activation = 0
  private get activeTab() {
    return this.activeId ? this.tabs.get(this.activeId) : undefined
  }
  private get page() {
    return this.activeTab?.page
  }
  /** 策略同步递增序号，防止早发晚到的 `/studio` 响应覆盖较新的策略快照。 */
  private refreshId = 0
  private policySelector?: ReturnType<typeof compilePolicies>
  private policyRefresh?: Promise<void>
  /** 最近一次由 React 工作台同步过来的浏览容器矩形与可见标记。 */
  private bounds = emptyBounds()
  /** 当前实际挂载在 `win.contentView` 中的原生子视图引用。 */
  private visible?: WebContentsView
  private devtools?: DevTools
  private devtoolsBounds = emptyBounds()
  /** 拖动期间保留原生视图与网页状态，只暂时隐藏原生绘制层。 */
  private frozen = false
  private freezeToken?: string
  private closed = false
  private recent?: RecentPages

  /**
   * 创建窗口原生视图管理器。
   * @param win 工作台主窗口实例。
   * @param origin 本地回环握手服务源站地址。
   * @param emit 向工作台渲染进程转发事件的回调。
   */
  constructor(
    private win: BrowserWindow,
    private origin: string,
    private emit: Emit,
  ) {}

  list() {
    return {
      tabs: [...this.tabs.values()].map(({ state }) => ({ ...state })),
      activeId: this.activeId,
      activation: this.activation,
    }
  }

  private publishTabs() {
    this.emit('tabs.changed', this.list())
  }

  private blank(env: string) {
    const id = randomUUID()
    const tab: BrowserTab = {
      env,
      state: { id, url: '', loading: false, canGoBack: false, canGoForward: false },
      navigationRequest: 0,
      hits: { ids: [] },
    }
    this.tabs.set(id, tab)
    return tab
  }

  private hasTab(tab: BrowserTab) {
    return !this.closed && this.environment === tab.env && this.tabs.get(tab.state.id) === tab
  }

  private emitCurrent() {
    const tab = this.activeTab
    if (!tab) return
    const owner = { tabId: tab.state.id, activation: this.activation }
    if (this.space === 'browse') this.emit('view.changed', { ...tab.state, ...owner })
    this.emit('policy.status', { ...tab.hits, ...owner })
  }

  private deactivate(tab?: BrowserTab) {
    const page = tab?.page
    if (!tab || !page || page.wc.isDestroyed()) return
    // 清理只作用于旧网页；长期策略由扩展独立维护。
    const cleanup = Promise.all(
      ['capture.cancel', 'matcher.clear'].map((method) => page.command(method).catch(() => {})),
    ).then(() => {})
    tab.cleanup = cleanup
    void cleanup.then(() => {
      if (tab.cleanup === cleanup) tab.cleanup = undefined
    })
  }

  private activate(tab: BrowserTab) {
    if (tab.state.id === this.activeId) return
    const old = this.activeTab
    this.bounds.visible = false
    this.endFreeze()
    this.closeDevTools()
    this.activation++
    this.activeId = tab.state.id
    this.deactivate(old)
    this.render()
    if (tab.state.url && !tab.state.blocked)
      this.remember(tab.env, { url: tab.state.url, title: tab.state.title ?? '' })
  }

  private requireBrowse() {
    if (this.closed || this.space !== 'browse') throw Error('请先切换至浏览与采集')
  }

  newTab(env: string) {
    this.requireBrowse()
    if (!this.environment) this.environment = env
    if (this.environment !== env) throw Error('工作区已切换')
    this.activate(this.blank(env))
    this.publishTabs()
    this.emitCurrent()
    return this.list()
  }

  selectTab(id: string) {
    this.requireBrowse()
    const tab = this.tabs.get(id)
    if (!tab) throw Error('标签页已关闭')
    this.activate(tab)
    this.publishTabs()
    this.emitCurrent()
    return this.list()
  }

  closeTab(id: string) {
    this.requireBrowse()
    const tab = this.tabs.get(id)
    if (!tab) return this.list()
    if (this.activeId === id) {
      const ordered = [...this.tabs.values()]
      const index = ordered.indexOf(tab)
      this.activate(ordered[index + 1] ?? ordered[index - 1] ?? this.blank(tab.env))
    }
    this.tabs.delete(id)
    this.dispose(tab)
    this.publishTabs()
    this.emitCurrent()
    return this.list()
  }

  /** 绑定请求发起时的页及激活代次，用于阻止离开后返回的异步响应。 */
  activeCheck(page: Page) {
    const activation = this.activation
    return () =>
      !this.closed &&
      this.space === 'browse' &&
      this.page === page &&
      !page.wc.isDestroyed() &&
      this.activation === activation
  }

  /** 重新激活同一页时，等上轮清理回执后再发送新采集命令。 */
  async waitActive(isActive: () => boolean) {
    if (!isActive()) throw Error('标签页已切换')
    const cleanup = this.activeTab?.cleanup
    if (cleanup) await cleanup
    if (!isActive()) throw Error('标签页已切换')
  }

  /**
   * 切换工作台顶层空间：离开 `browse` 时自动取消正在进行的点选与高亮预览并隐藏原生视图；
   * 切回 `browse` 时重新挂载原生视图并推送当前页面状态。
   * @param next 目标工作台空间。
   */
  select(next: Space) {
    if (next !== this.space) {
      this.bounds.visible = false
      this.endFreeze()
      this.closeDevTools()
      this.activation++
      const previous = this.space
      this.space = next
      if (previous === 'browse') this.deactivate(this.activeTab)
      this.publishTabs()
    }
    this.render()
    if (next === 'browse') this.emitCurrent()
  }

  /**
   * 在浏览空间内向当前页面转发预览清理类指令（若处于策略页或无页面则静默忽略）。
   * @param method 清理指令名。
   * @param payload 指令参数。
   */
  async resetPreview(method: string, payload: Input) {
    const tab = payload.tabId === undefined ? this.activeTab : this.tabs.get(payload.tabId)
    if (!tab?.page || tab.page.wc.isDestroyed() || tab.page.access.notice) return
    if (
      tab.state.id === this.activeId &&
      payload.activation !== undefined &&
      payload.activation !== this.activation
    )
      return
    const isActive = this.activeCheck(tab.page)
    // 显式归属的卸载清理可以在后台执行，避免旧 React 会话清理新网页。
    if (payload.tabId !== undefined || this.space === 'browse')
      await tab.page.command(method, payload).catch((error) => {
        if (isActive()) throw error
      })
  }

  /**
   * 获取当前处于浏览空间且已打开的 `Page` 实例。
   * @returns 当前活跃页面对象。
   * @throws 当前不在浏览空间或尚未打开页面时抛出错误。
   */
  current(tabId?: string, activation?: number): Page {
    if (!this.matchesActive(tabId, activation)) throw Error('标签页已切换')
    if (this.space !== 'browse' || !this.page || this.page.wc.isDestroyed())
      throw Error('请先打开页面')
    return this.page
  }

  /**
   * 读取当前浏览页面的环境 ID 与 URL（用于开发模式热重启前保存恢复位置）。
   * @returns 若页面存活返回 `{ env, url }`，否则返回 `undefined`。
   */
  location() {
    const tab = this.activeTab
    if (tab?.state.url && !tab.state.blocked) return { env: tab.env, url: tab.state.url }
  }

  /**
   * 读取指定工作区环境的最近浏览记录。
   * @param env 工作区环境 ID。
   * @returns 最近访问的 `{ url, title }` 或 `undefined`。
   */
  recentPage(env: string) {
    return (this.recent ??= new RecentPages(storageScope())).read(env)
  }

  /**
   * 切换选中的工作区环境：立即隐藏原生视图，若与现有页面环境不一致则卸载旧页面。
   * @param env 目标工作区环境 ID。
   */
  useEnvironment(env: string) {
    this.bounds.visible = false
    this.endFreeze()
    this.closeDevTools()
    this.activation++
    if (this.environment !== env) {
      this.environment = env
      this.clearTabs()
    } else {
      this.deactivate(this.activeTab)
    }
    if (!this.activeTab) this.activate(this.blank(env))
    this.render()
    this.publishTabs()
    this.emitCurrent()
  }

  /** 校验并持久化当前环境的最近浏览网页（忽略浏览器错误页或非 HTTP 内部页）。 */
  private remember(env: string, value: RecentPage) {
    try {
      const location = { url: address(value.url), title: value.title.slice(0, 160) }
      const recent = (this.recent ??= new RecentPages(storageScope()))
      recent.remember(env, location)
    } catch {
      // 浏览器错误页和内部握手页不构成可恢复的浏览位置。
    }
  }

  private matchesActive(tabId?: string, activation?: number) {
    return (
      (tabId === undefined || tabId === this.activeId) &&
      (activation === undefined || activation === this.activation)
    )
  }

  /**
   * 接收工作台 React 容器上报的原生视口布局矩形并立即同步到 `WebContentsView`。
   * @param payload 包含非负安全整数 `x`、`y`、`width`、`height`（均 `< 50000`）与 `visible` 布尔值。
   * @throws 坐标或尺寸超出安全整数范围时抛出错误。
   */
  resize(payload: Input) {
    if (!this.matchesActive(payload.tabId, payload.activation)) return
    this.bounds = checkedBounds(payload)
    this.render()
  }

  /** DevTools 与网页共用同一客户区坐标校验。 */
  resizeDevTools(payload: Input) {
    if (!this.devtools) return
    if (!this.matchesActive(payload.tabId, payload.activation)) return
    // 快速关开时，旧占位组件的卸载消息不能隐藏新创建的 DevTools。
    if (payload.viewId !== undefined && payload.viewId !== this.devtools.contents.id) return
    this.devtoolsBounds = checkedBounds(payload)
    this.render()
  }

  /** 主窗口、客体网页及 DevTools 内使用同一组浏览器快捷键。 */
  shortcut(event: Electron.Event, input: Electron.Input) {
    if (input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    if (
      (input.control || input.meta) &&
      !input.alt &&
      (key === 'tab' || (!input.shift && ['t', 'w'].includes(key)))
    ) {
      event.preventDefault()
      if (input.isAutoRepeat || this.closed || this.space !== 'browse' || !this.environment) return
      const action = key === 't' ? 'new' : key === 'w' ? 'close' : input.shift ? 'previous' : 'next'
      this.emit('tabs.shortcut', { action })
      return
    }
    if (input.key !== 'F12') return
    event.preventDefault()
    if (!input.isAutoRepeat) {
      try {
        this.toggleDevTools()
      } catch {
        this.emit('service.error', { message: '无法打开开发者工具，请重试。' })
      }
    }
  }

  /** 为当前客体网页创建独立的原生 DevTools 视图，关闭时释放其 WebContents。 */
  toggleDevTools(force?: boolean, tabId?: string, activation?: number) {
    if (!this.matchesActive(tabId, activation)) return { open: false }
    const open = force ?? !this.devtools
    if (!open) {
      this.closeDevTools()
      return { open: false }
    }
    if (this.devtools) return { open: true }
    if (this.closed || this.space !== 'browse' || !this.bounds.visible || this.frozen)
      return { open: false }
    const target = this.page?.wc
    const owner = this.activeId
    if (!owner || !target || target.isDestroyed()) return { open: false }

    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const onClosed = () => {
      if (this.devtools?.view === view) this.closeDevTools(false)
    }
    const contents = view.webContents
    this.devtools = { tabId: owner, view, contents, target, onClosed }
    this.devtoolsBounds = emptyBounds()
    try {
      view.setVisible(false)
      this.win.contentView.addChildView(view)
      target.once('devtools-closed', onClosed)
      target.once('destroyed', onClosed)
      contents.once('destroyed', onClosed)
      contents.on('before-input-event', (event, input) => {
        if (this.devtools?.view === view && this.activeId === owner) this.shortcut(event, input)
      })
      target.setDevToolsWebContents(contents)
      target.openDevTools({ mode: 'detach', activate: false })
      this.render()
      this.emit('devtools.changed', { open: true, viewId: contents.id, tabId: owner })
      return { open: true }
    } catch (error) {
      this.closeDevTools()
      throw error
    }
  }

  private closeDevTools(closeTarget = true) {
    const tools = this.devtools
    if (!tools) return
    this.devtools = undefined
    this.devtoolsBounds = emptyBounds()
    const { view, contents, target, onClosed } = tools
    if (!target.isDestroyed()) {
      target.removeListener('devtools-closed', onClosed)
      target.removeListener('destroyed', onClosed)
      if (closeTarget) {
        try {
          target.closeDevTools()
        } catch {
          // 自定义 DevTools WebContents 仍由宿主负责关闭。
        }
      }
    }
    if (!this.win.isDestroyed() && this.win.contentView.children.includes(view))
      this.win.contentView.removeChildView(view)
    if (!contents.isDestroyed()) {
      contents.removeListener('destroyed', onClosed)
      contents.close()
    }
    this.emit('devtools.changed', { open: false, tabId: tools.tabId })
  }

  private endFreeze() {
    this.frozen = false
    this.freezeToken = undefined
  }

  /**
   * 启动拖动时立即隐藏原生层，截图异步返回且不会再次改变显隐。
   * 结束时同一请求提交最终布局并恢复视图，废弃旧拖动的结束请求。
   */
  async freeze(payload: Input) {
    if (!this.matchesActive(payload.tabId, payload.activation)) return {}
    const token = typeof payload.token === 'string' ? payload.token : undefined
    if (payload.active === true) {
      if (this.closed || this.space !== 'browse' || !this.bounds.visible || !this.page) return {}
      const page = frozenImage(this.visible)
      const devtools = frozenImage(this.devtools?.view)
      this.frozen = true
      this.freezeToken = token
      this.render()
      return { page: await page, devtools: await devtools }
    }
    if (payload.active !== false || !this.frozen || token !== this.freezeToken) return {}
    try {
      // 若拖动期间弹出了对话框或离开浏览页，保留主进程已经记录的隐藏状态。
      if (payload.page && this.bounds.visible) this.bounds = checkedBounds(payload.page)
      if (payload.devtools && this.devtoolsBounds.visible)
        this.devtoolsBounds = checkedBounds(payload.devtools)
    } finally {
      this.endFreeze()
      this.render()
    }
    return {}
  }

  /**
   * 根据当前空间与 `bounds` 将原生 `WebContentsView` 挂载/卸出主窗口内容层，并按窗口实际客户区裁剪坐标。
   */
  private render() {
    if (this.closed || this.win.isDestroyed()) return
    const view = this.space === 'browse' ? this.page?.view : undefined
    if (this.visible && this.visible !== view) {
      if (this.win.contentView.children.includes(this.visible)) {
        this.visible.setVisible(false)
        this.win.contentView.removeChildView(this.visible)
      }
      this.visible = undefined
    }
    if (view && !view.webContents.isDestroyed()) {
      if (!this.visible) {
        this.win.contentView.addChildView(view)
        this.visible = view
      }
      this.renderView(view, this.bounds)
    }
    if (this.devtools && !this.devtools.contents.isDestroyed()) {
      this.renderView(this.devtools.view, {
        ...this.devtoolsBounds,
        visible: this.space === 'browse' && this.bounds.visible && this.devtoolsBounds.visible,
      })
    }
  }

  private renderView(view: WebContentsView, { x, y, width, height, visible }: ViewBounds) {
    const [w, h] = this.win.getContentSize()
    // 只有当工作台声明可见且左上角坐标位于窗口客户区内时才显示，并将宽高钳制在客户区边界内。
    const show = visible && x < w && y < h
    if (show && !this.frozen)
      view.setBounds({ x, y, width: Math.min(width, w - x), height: Math.min(height, h - y) })
    view.setVisible(show && !this.frozen)
  }

  /** 关闭一个标签页，包括可能尚在握手阶段的客体网页。 */
  private dispose(tab: BrowserTab) {
    tab.navigationRequest++
    tab.page?.close()
    tab.connecting?.close()
    tab.page = undefined
    tab.connecting = undefined
  }

  private clearTabs() {
    this.endFreeze()
    this.closeDevTools()
    this.refreshId++
    this.policySelector = undefined
    this.policyRefresh = undefined
    const old = [...this.tabs.values()]
    this.tabs.clear()
    this.activeId = undefined
    this.render()
    for (const tab of old) this.dispose(tab)
  }

  /** 获取或按需初始化指定工作区环境的 `BrowserProfile`（初始化失败时自动清理缓存与残留资源）。 */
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

  /**
   * 将页面事件归属到确定的标签页。仅活动页向采集工作台转发事件，
   * 后台页仍更新标题、导航历史与实时策略命中缓存。
   */
  private pageEvent(tab: BrowserTab, page: Page, type: string, payload: unknown) {
    if (!this.hasTab(tab) || tab.page !== page) return
    const active = this.activeId === tab.state.id
    const value = payload && typeof payload === 'object' ? (payload as Input) : {}
    const owner = { tabId: tab.state.id, activation: this.activation }
    if (type === 'view.visited') {
      if (active && tab.state.url) this.remember(tab.env, payload as RecentPage)
      return
    }
    if (type === 'view.changed') {
      // 首次握手的内部地址不会成为可见的标签页网址。
      if (!value.url || value.url.startsWith(this.origin + '/handshake?')) return
      const resetHits =
        value.blocked !== tab.state.blocked ||
        value.url !== tab.state.url ||
        (value.loading && !tab.state.loading)
      if (resetHits) tab.hits = { ids: [] }
      tab.state = { ...tab.state, ...value, id: tab.state.id }
      this.publishTabs()
      if (active && this.space === 'browse') this.emit('view.changed', { ...tab.state, ...owner })
      if (active && resetHits) this.emit('policy.status', { ...tab.hits, ...owner })
      return
    }
    if (type === 'policy.status') tab.hits = value
    if (tab.cleanup && (type.startsWith('capture.') || type.startsWith('matcher.'))) return
    if (active && (type === 'policy.status' || this.space === 'browse'))
      this.emit(type, { ...value, ...owner })
  }

  /** 在现有的标签页记录中惰性创建客体网页，并在真实页面导航前加载策略。 */
  private async connect(tab: BrowserTab) {
    await api('/workspace/' + tab.env)
    if (!this.hasTab(tab)) throw Error('标签页已关闭')
    const profile = await this.profile(tab.env)
    if (!this.hasTab(tab)) throw Error('标签页已关闭')
    const page = new Page(
      profile,
      (type, payload) => this.pageEvent(tab, page, type, payload),
      async (link) => {
        if (this.hasTab(tab) && this.space === 'browse' && this.page === page)
          await asUser(() => this.openLink(tab, link))
      },
    )
    tab.connecting = page
    try {
      await page.bind(this.origin)
      if (this.win.isDestroyed() || !this.hasTab(tab)) throw Error('标签页已关闭')
      tab.connecting = undefined
      tab.page = page
      page.wc.once('destroyed', () => {
        if (!this.hasTab(tab) || tab.page !== page) return
        tab.page = undefined
        tab.hits = { ids: [] }
        tab.state = {
          id: tab.state.id,
          url: '',
          loading: false,
          canGoBack: false,
          canGoForward: false,
        }
        if (tab.state.id === this.activeId) {
          this.activation++
          this.bounds.visible = false
          this.endFreeze()
          this.closeDevTools()
        }
        this.render()
        this.publishTabs()
        if (tab.state.id === this.activeId) this.emitCurrent()
      })
      page.wc.on('before-input-event', (event, input) => {
        if (this.page === page && this.space === 'browse') this.shortcut(event, input)
      })
      if (this.policySelector) page.policies(this.policySelector)
      await this.syncPolicies()
      if (!this.hasTab(tab) || tab.page !== page || page.wc.isDestroyed())
        throw Error('标签页已关闭')
      this.render()
      return page
    } catch (error) {
      if (tab.connecting === page) tab.connecting = undefined
      if (tab.page === page) tab.page = undefined
      this.render()
      page.close()
      throw error
    }
  }

  private async pageFor(tab: BrowserTab) {
    if (tab.opening) return tab.opening
    if (tab.page && !tab.page.wc.isDestroyed()) return tab.page
    const pending = this.connect(tab)
    tab.opening = pending
    try {
      return await pending
    } finally {
      if (tab.opening === pending) tab.opening = undefined
    }
  }

  /** 旧入口保留当前标签页复用语义，创建多个标签页则由 tabs.new 控制。 */
  private activeFor(env: string, tabId?: string, activation?: number) {
    this.requireBrowse()
    if (!this.matchesActive(tabId, activation) || (tabId !== undefined && this.environment !== env))
      throw Error('标签页已切换')
    if (this.environment !== env || !this.activeTab) this.useEnvironment(env)
    return this.activeTab!
  }

  async navigate(env: string, url: string, reuse = false, tabId?: string, activation?: number) {
    const target = address(url)
    const tab = this.activeFor(env, tabId, activation)
    return this.navigateTab(tab, target, reuse)
  }

  private async navigateTab(
    tab: BrowserTab,
    url: string,
    reuse: boolean,
    referrer?: Link['referrer'],
  ) {
    const request = ++tab.navigationRequest
    if (!reuse || tab.state.url !== url || tab.state.loading) {
      tab.hits = { ids: [] }
      if (tab.state.id === this.activeId)
        this.emit('policy.status', {
          ...tab.hits,
          tabId: tab.state.id,
          activation: this.activation,
        })
    }
    tab.state = { ...tab.state, loading: true }
    this.publishTabs()
    try {
      const page = await this.pageFor(tab)
      if (!this.hasTab(tab) || tab.navigationRequest !== request) throw Error('标签页已变化')
      if (reuse && url === page.wc.getURL() && !page.wc.isLoadingMainFrame()) page.changed()
      else await page.navigate(url, referrer)
      if (!this.hasTab(tab) || tab.navigationRequest !== request) throw Error('标签页已变化')
    } finally {
      if (this.hasTab(tab) && tab.navigationRequest === request && tab.state.loading) {
        tab.state = {
          ...tab.state,
          loading: tab.page?.wc.isDestroyed() === false ? tab.page.wc.isLoadingMainFrame() : false,
        }
        this.publishTabs()
        if (tab.state.id === this.activeId && this.space === 'browse')
          this.emit('view.changed', {
            ...tab.state,
            tabId: tab.state.id,
            activation: this.activation,
          })
      }
    }
  }

  /** 普通前台新标签链接继承当前环境与 Referrer，但保留原页及其历史。 */
  private async openLink(source: BrowserTab, link: Link) {
    const tab = this.blank(source.env)
    this.activate(tab)
    this.publishTabs()
    this.emitCurrent()
    await this.navigateTab(tab, link.url, false, link.referrer).catch((error) => {
      if (!this.hasTab(tab) || tab.state.id !== this.activeId) return
      this.emit('service.error', { message: (error as Error).message, tabId: tab.state.id })
    })
  }

  /**
   * 从业务服务拉取当前环境的最新策略清单，经 `compilePolicies()` 编译后注入当前页面生效。
   * 使用 `refreshId` 序号守卫丢弃过期响应。
   */
  async syncPolicies() {
    const env = this.environment
    if (!env || ![...this.tabs.values()].some((tab) => tab.page)) return
    const seq = ++this.refreshId
    const refresh = api('/studio?envId=' + env)
      .then((state) => {
        if (this.closed || seq !== this.refreshId || this.environment !== env) return
        this.policySelector = compilePolicies(state)
        for (const tab of this.tabs.values()) tab.page?.policies(this.policySelector)
      })
      .catch((error) => {
        if (!this.closed && seq === this.refreshId && this.environment === env) {
          this.policySelector = undefined
          for (const tab of this.tabs.values()) tab.page?.access.unavailable()
        }
        throw error
      })
    this.policyRefresh = refresh
    try {
      let pending = refresh
      // 新开的标签页也等待并发更新中最新的策略快照，避免短暂使用过期规则。
      for (;;) {
        await pending
        const latest = this.policyRefresh
        if (!latest || latest === pending || this.environment !== env) break
        pending = latest
      }
    } finally {
      if (this.policyRefresh === refresh) this.policyRefresh = undefined
    }
  }

  /** 彻底关闭所有页面与已创建的浏览器环境分区，并从主窗口移除挂载的原生视图。 */
  close() {
    this.closed = true
    this.activation++
    if (this.visible && !this.win.isDestroyed()) this.win.contentView.removeChildView(this.visible)
    this.visible = undefined
    this.clearTabs()
    for (const profile of this.profiles.values())
      void profile.then((p) => p.close()).catch(() => {})
  }
}
