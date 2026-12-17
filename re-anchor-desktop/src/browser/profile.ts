/**
 * @file 隔离浏览器环境（Session 分区）与隐藏扩展中继桥接模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 为每个「账号作用域 + 工作区环境 ID」创建持久化隔离的 Electron `Session` 分区，并默认拒绝所有浏览器敏感权限请求。
 * 2. 在该隔离分区内加载内置 Chrome 扩展（`re-anchor-extension/dist`），启动一个隐藏的 `BrowserWindow` 加载
 *    `chrome-extension://<extId>/relay.html` 并注入 `preload/relay-preload.js`，打通「主进程 <-> 中继页 <-> 扩展内容脚本」的双向通信。
 * 3. 维护全部分区文档路由表 `routes`（键为 `tab/frame`，值含 `documentEpoch`），用 `documentEpoch` 精确拦截导航后残留的陈旧事件与过期命令回执。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（与隐藏中继页渲染进程通过 `relay:report` / `relay:command` 跨进程通信）。
 * - 上游调用方：`browser/window-pages.ts`（按环境复用 `BrowserProfile`）、`browser/browser.ts`（挂载 `Page` 并经由 `send()` 下发扩展指令）、`testing/smoke.ts`。
 * - 下游依赖：`preload/relay-preload.ts`（中继页预加载脚本）、`re-anchor-extension/dist`、`contracts/relay`、`app/account.ts`、`shared/common.ts`。
 */
import { BrowserWindow, ipcMain, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { id, Input, root, until } from '../shared/common'
import { storageScope } from '../app/account'

import type { Outbound, Route } from '../../../contracts/relay'

/** 扩展内容脚本上报的文档握手路由信息（包含 `tab`、`frame`、`documentEpoch` 与 `url`）。 */
type DocumentRoute = Extract<Outbound, { kind: 'hello' }>

/** 等待扩展中继返回结果的在途命令记录。 */
type PendingRequest = {
  route: Route
  resolve: (data: Input) => void
  reject: (error: Error) => void
}

/** 挂载到 `BrowserProfile` 上的页面抽象接口，避免与 `browser.ts` 产生循环依赖。 */
interface ConnectedPage {
  tab?: number
  sync(route: Route): void
  onEvent(type: string, payload: unknown): void
  close(): void
}

/** 客体网页与隐藏中继页通用的安全沙箱 `webPreferences` 基准配置。 */
export const sandbox = {
  sandbox: true,
  nodeIntegration: false,
  contextIsolation: true,
  webSecurity: true,
}

/** 生成某文档帧在路由表中的唯一键：`"<tab>/<frame>"`。 */
const routeKey = (message: Route) => message.tab + '/' + message.frame

/**
 * 获取指定环境对应的持久化 Electron `Session` 分区。
 * 分区名包含账号隔离前缀（`storageScope()`）与环境 ID，保证不同账号、不同工作区的 Cookie/LocalStorage 彻底隔离。
 * @param env 工作区环境 ID。
 * @returns 对应的持久化 `Electron.Session`。
 */
export const partition = (env: string) =>
  session.fromPartition('persist:ra-' + (storageScope() ? storageScope() + '-' : '') + id(env))

/**
 * 仅在冒烟/集成测试模式（`--ra-smoke`）下输出浏览器与中继调试日志，常规运行保持静默。
 * @param values 待输出的日志参数。
 */
export const log = (...values: unknown[]) => {
  if (process.argv.includes('--ra-smoke')) console.log(...values)
}

/**
 * 单个工作区环境的浏览器运行时容器：承载隔离 Session、内置扩展、隐藏中继窗口以及与扩展内容脚本的 RPC 调度。
 */
export class BrowserProfile {
  /** 隐藏的扩展中继窗口，专门承载 `relay.html` 桥接 Electron IPC 与 Chrome Extension Runtime。 */
  private relay!: BrowserWindow
  private ready = false
  /** 当前分区内所有存活文档帧的最新握手信息（key 为 `tab/frame`）。 */
  readonly routes = new Map<string, DocumentRoute>()
  /** 已发出但尚未收到扩展回执的命令表（key 为 `requestId`）。 */
  private pending = new Map<string, PendingRequest>()
  private views = new Set<ConnectedPage>()
  /** 本环境独占的持久化隔离 Session。 */
  readonly session: Electron.Session

  /**
   * 初始化指定工作区环境的隔离 Session，并一律拒绝网页摄像头/定位/通知等权限请求。
   * @param env 工作区环境 ID。
   */
  constructor(readonly env: string) {
    this.session = partition(env)
    this.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    this.session.setPermissionCheckHandler(() => false)
  }

  /**
   * 加载内置扩展、创建隐藏 `relay.html` 中继窗口并等待中继发送 `ready` 握手信号。
   * @returns 初始化完成后的当前 `BrowserProfile` 实例。
   * @throws 扩展加载失败或 5 秒内未收到中继 `ready` 信号时抛出错误。
   */
  async open() {
    const folder = join(root, 're-anchor-extension', 'dist')
    const loader = this.session.extensions
    const ext =
      loader.getAllExtensions().find((x) => x.path === folder) ||
      (await loader.loadExtension(folder))
    // Electron 主进程无法直接与 MV3 扩展内容脚本通信，因此启动一个同 Session 的隐藏窗口加载 relay.html 作为桥接器。
    const relay = new BrowserWindow({
      show: false,
      webPreferences: {
        ...sandbox,
        session: this.session,
        // 编译后当前文件位于 dist/browser/profile.js，需回退一层定位 dist/preload/relay-preload.js。
        preload: join(__dirname, '..', 'preload', 'relay-preload.js'),
        backgroundThrottling: false,
      },
    })
    this.relay = relay
    relay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    relay.webContents.on('will-navigate', (e) => e.preventDefault())
    relay.webContents.on('console-message', ({ message }) => log('中继', message))
    const url = 'chrome-extension://' + ext.id + '/relay.html'
    const listener = (e: Electron.IpcMainEvent, message: Outbound) => {
      // IPC 来源帧校验：只接受来自本中继窗口主框架且 URL 精确匹配该扩展 relay.html 的上报消息。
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

  /** 注册一个关联到当前环境的页面实例，以接收同步与事件分发。 */
  attach(page: ConnectedPage) {
    this.views.add(page)
  }

  /** 注销已关闭的页面实例。 */
  detach(page: ConnectedPage) {
    this.views.delete(page)
  }

  /**
   * 处理扩展中继页通过 `relay:report` 上报的各类消息（`ready` / `hello` / `gone` / `event` / `result`）。
   * 依靠 `documentEpoch` 拦截旧文档残留的异步事件与过期命令回执，避免跨导航串页。
   * @param message 符合 `Outbound` 契约的中继消息。
   */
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
      // 新文档或重连握手到达：刷新路由表的最新 documentEpoch，并触发对应页面重同步策略/点选态。
      this.routes.set(key, message)
      log('连接文档', key, message.url)
      for (const page of this.views) if (page.tab === message.tab) page.sync(message)
      return
    }
    // 核心防过期守卫：消息携带的 documentEpoch 与当前存活文档不一致时一律静默丢弃。
    if (this.routes.get(key)?.documentEpoch !== message.documentEpoch) return
    if (message.kind === 'gone') this.routes.delete(key)
    if (message.kind === 'event')
      for (const page of this.views)
        if (page.tab === message.tab) page.onEvent(message.type, message.payload)
    // 即使 Chromium 复用了同一个 tab 和 frame，页面导航后也会更换 documentEpoch，从而作废旧请求回执。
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

  /**
   * 通过隐藏中继页向指定文档帧（`tab` + `frame` + `documentEpoch`）下发扩展命令并等待回执。
   * @param route 目标文档路由（附带期望的 `documentEpoch`）。
   * @param method 扩展命令名（如 `policy.apply`、`capture.discover`、`capture.resolve` 等）。
   * @param payload 命令载荷对象。
   * @returns 扩展内容脚本执行后返回的数据对象。
   * @throws 文档代次已变更、6.5 秒超时、扩展返回错误或环境关闭时拒绝 Promise。
   */
  async send(route: Route, method: string, payload: Input = {}): Promise<Input> {
    // 发令前先检查目标文档代次是否仍然有效，避免对已卸载页面无效发令。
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

  /** 关闭该环境下挂载的所有页面，拒绝全部在途扩展请求，并销毁隐藏中继窗口。 */
  close() {
    for (const page of this.views) page.close()
    for (const pending of this.pending.values()) pending.reject(Error('浏览器环境已关闭'))
    if (this.relay && !this.relay.isDestroyed()) this.relay.destroy()
  }
}
