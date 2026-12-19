/**
 * @file 窗口原生浏览视图编排与坐标同步模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 管理挂载在工作台主窗口上的原生 `WebContentsView`：根据 React 渲染层上报的容器矩形（`view.bounds`）同步位置、尺寸与显隐，
 *    并在窗口尺寸变化时自动裁剪超出客户区边界的宽高。
 * 2. 在「浏览与采集（browse）」与「访问策略（policies）」之间切换时，从视觉树卸下视图但保留 `Page` 实例与浏览上下文，切回时无损恢复。
 * 3. 按工作区环境 ID 复用隔离的 `BrowserProfile`，通过递增序号 `pageRequest` / `refreshId` 解决并发切环境、切工作区与策略同步竞态。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（直接操作 `BrowserWindow.contentView` 子视图层级）。
 * - 上游调用方：`app/studio.ts`（每个已登录会话持有一个 `WindowPages` 实例，登出或过期时整套销毁重建）。
 * - 下游依赖：`browser/browser.ts`（`Page`）、`browser/profile.ts`（`BrowserProfile`）、`browser/recent-pages.ts`（最近浏览记录）、
 *   `app/policies.ts`（`compilePolicies`）、`app/account.ts`（`storageScope`）、`shared/common.ts`（`api`、`address`）。
 */
import { BrowserWindow, WebContentsView, type WebContents } from 'electron'
import { Page } from './browser'
import { BrowserProfile } from './profile'
import { compilePolicies } from '../app/policies'
import { address, api, Emit, Input, Space } from '../shared/common'
import { storageScope } from '../app/account'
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
  view: WebContentsView
  contents: WebContents
  target: WebContents
  onClosed: () => void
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
  private page?: Page
  /** 策略同步递增序号，防止早发晚到的 `/studio` 响应覆盖较新的策略快照。 */
  private refreshId = 0
  /** 打开/切换页面请求递增序号，用于在异步等待期间取消过期请求。 */
  private pageRequest = 0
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
      this.pageRequest++
      if (this.space === 'browse' && this.page)
        for (const method of ['capture.cancel', 'matcher.clear'])
          void this.page.command(method).catch(() => {})
      this.space = next
    }
    this.render()
    if (next === 'browse') this.page?.changed()
  }

  /**
   * 在浏览空间内向当前页面转发预览清理类指令（若处于策略页或无页面则静默忽略）。
   * @param method 清理指令名。
   * @param payload 指令参数。
   */
  async resetPreview(method: string, payload: Input) {
    if (this.space === 'browse') await this.page?.command(method, payload)
  }

  /**
   * 获取当前处于浏览空间且已打开的 `Page` 实例。
   * @returns 当前活跃页面对象。
   * @throws 当前不在浏览空间或尚未打开页面时抛出错误。
   */
  current(): Page {
    if (this.space !== 'browse' || !this.page) throw Error('请先打开页面')
    return this.page
  }

  /**
   * 读取当前浏览页面的环境 ID 与 URL（用于开发模式热重启前保存恢复位置）。
   * @returns 若页面存活返回 `{ env, url }`，否则返回 `undefined`。
   */
  location() {
    const page = this.page
    if (page && !page.wc.isDestroyed()) return { env: page.profile.env, url: page.wc.getURL() }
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
    if (this.page?.profile.env !== env) {
      this.pageRequest++
      this.remove()
    }
    this.render()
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

  /**
   * 接收工作台 React 容器上报的原生视口布局矩形并立即同步到 `WebContentsView`。
   * @param payload 包含非负安全整数 `x`、`y`、`width`、`height`（均 `< 50000`）与 `visible` 布尔值。
   * @throws 坐标或尺寸超出安全整数范围时抛出错误。
   */
  resize(payload: Input) {
    this.bounds = checkedBounds(payload)
    this.render()
  }

  /** DevTools 与网页共用同一客户区坐标校验。 */
  resizeDevTools(payload: Input) {
    if (!this.devtools) return
    // 快速关开时，旧占位组件的卸载消息不能隐藏新创建的 DevTools。
    if (payload.viewId !== undefined && payload.viewId !== this.devtools.contents.id) return
    this.devtoolsBounds = checkedBounds(payload)
    this.render()
  }

  /** 主窗口、客体网页与 DevTools 内的 F12 都由宿主控制，避免触发默认开发者工具。 */
  devToolsShortcut(event: Electron.Event, input: Electron.Input) {
    if (input.type !== 'keyDown' || input.key !== 'F12') return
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
  toggleDevTools(force?: boolean) {
    const open = force ?? !this.devtools
    if (!open) {
      this.closeDevTools()
      return { open: false }
    }
    if (this.devtools) return { open: true }
    if (this.closed || this.space !== 'browse' || !this.bounds.visible || this.frozen)
      return { open: false }
    const target = this.page?.wc
    if (!target || target.isDestroyed()) return { open: false }

    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const onClosed = () => {
      if (this.devtools?.view === view) this.closeDevTools(false)
    }
    const contents = view.webContents
    this.devtools = { view, contents, target, onClosed }
    this.devtoolsBounds = emptyBounds()
    try {
      view.setVisible(false)
      this.win.contentView.addChildView(view)
      target.once('devtools-closed', onClosed)
      target.once('destroyed', onClosed)
      contents.once('destroyed', onClosed)
      contents.on('before-input-event', (event, input) => this.devToolsShortcut(event, input))
      target.setDevToolsWebContents(contents)
      target.openDevTools({ mode: 'detach', activate: false })
      this.render()
      this.emit('devtools.changed', { open: true, viewId: contents.id })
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
    this.emit('devtools.changed', { open: false })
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
    if (this.closed) return
    const view = this.space === 'browse' ? this.page?.view : undefined
    if (this.visible && this.visible !== view) {
      this.win.contentView.removeChildView(this.visible)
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

  /** 卸载并关闭当前页面实例。 */
  private remove() {
    this.endFreeze()
    this.closeDevTools()
    const old = this.page
    this.page = undefined
    this.render()
    old?.close()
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
   * 打开（或复用）指定工作区环境的内置浏览页：
   * 1. 向服务端校验工作区权限（`GET /workspace/:env`）；
   * 2. 打开隔离浏览器环境并创建 `Page`；
   * 3. 通过 `/handshake` 绑定扩展 `tabId`；
   * 4. 拉取最新策略并渲染挂载视图。
   * 任意异步边界都会校验 `pageRequest` 与空间状态，防止并发切换产生幽灵视图。
   * @param env 目标工作区环境 ID。
   * @returns 已握手并同步策略的 `Page` 实例。
   */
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
      // 策略命中状态（policy.status）在策略管理页也需要实时反映，其余页面事件仅在 browse 空间上报。
      if (type === 'policy.status' || this.space === 'browse') this.emit(type, payload)
    })
    try {
      await page.bind(this.origin)
      if (this.win.isDestroyed() || this.space !== 'browse' || request !== this.pageRequest)
        throw Error('工作区已切换')
      this.page = page
      page.wc.on('before-input-event', (event, input) => {
        if (this.page === page) this.devToolsShortcut(event, input)
      })
      await this.syncPolicies()
      this.render()
      return page
    } catch (error) {
      if (this.page === page) this.remove()
      else page.close()
      throw error
    }
  }

  /**
   * 从业务服务拉取当前环境的最新策略清单，经 `compilePolicies()` 编译后注入当前页面生效。
   * 使用 `refreshId` 序号守卫丢弃过期响应。
   */
  async syncPolicies() {
    const page = this.page
    if (!page) return
    const seq = ++this.refreshId
    const state = await api('/studio?envId=' + page.profile.env)
    if (seq === this.refreshId && this.page === page) page.policies(compilePolicies(state))
  }

  /** 彻底关闭所有页面与已创建的浏览器环境分区，并从主窗口移除挂载的原生视图。 */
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
