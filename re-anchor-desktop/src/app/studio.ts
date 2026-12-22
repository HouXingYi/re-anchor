/**
 * @file 工作台主控与 IPC 指令分发中心（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 创建并配置工作台主窗口 `BrowserWindow`（启用沙箱、上下文隔离、禁用新窗口与非法导航、注入受限 `preload.js`、配置 Windows 任务栏详情）。
 * 2. 注册并守护 `studio:request` IPC 处理器：严格校验调用方确为主窗口主框架且来源 URL 与工作台一致，防止被子帧或第三方页面越权调用。
 * 3. 作为中枢调度所有工作台指令：账号登录态管理、业务 API 白名单代理与策略热同步、工作区切换、原生浏览视图布局、元素点选采集及 AI 辅助编排。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程。
 * - 上游调用方：`main.ts`（正常启动）与 `testing/workbench-test.ts`（端到端工作台集成测试）实例化 `Studio`；
 *   工作台渲染进程 `re-anchor-web` 通过 `preload/preload.ts` 暴露的 `window.reAnchor` 发起 IPC 请求并接收 `studio:event`。
 * - 下游依赖：`browser/window-pages.ts`（管理原生 `WebContentsView` 与扩展中继）、`app/account.ts`（会话与鉴权）、
 *   `ai/configure.ts`（AI 采集编排）、`ai/analysis-diagnostics.ts`、`system/taskbar.ts`、`app/development.ts`、`shared/common.ts`。
 */
import { logAnalysis } from '../ai/analysis-diagnostics'
import { assist } from '../ai/configure'
import { assistSelector } from '../ai/selector'
import type { ConfigInput, SelectorAssistInput } from '../../../contracts/policy'
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api, exposedPath, id, Input, root, Space } from '../shared/common'
import { taskbarDetails } from '../system/taskbar'
import { WindowPages } from '../browser/window-pages'
import { account, asUser, signedIn } from './account'
import { assets, consumeLocation, development, restart } from './development'

/** 允许转发到当前浏览页内置扩展的采集与匹配预览指令集合。 */
const captureCommands = new Set([
  'matcher.preview',
  'matcher.previewGroup',
  'capture.layer',
  'capture.hint',
  'matcher.clear',
  'capture.pick',
  'capture.cancel',
  'capture.snapshot',
  'matcher.block',
  'selector.context',
  'selector.test',
])

/** 工作台支持的顶层空间白名单。 */
const workspaces = new Set<Space>(['browse', 'policies'])

/**
 * 判断某条指令是否属于清理高亮、取消点选或关闭预览遮罩的复位类操作。
 * 这类操作在登录失效或卸载旧工作区期间需要容错放行，避免产生无害报错。
 * @param method IPC 方法名。
 * @param payload IPC 参数对象。
 * @returns 若为预览/点选复位类指令则返回 `true`。
 */
function resetPreview(method: string, payload: Input) {
  return (
    method === 'matcher.clear' ||
    method === 'capture.cancel' ||
    (method === 'capture.hint' && payload.enabled === false) ||
    (method === 'matcher.block' && payload.enabled === false)
  )
}

/**
 * 工作台主控制器：封装主窗口生命周期、安全 IPC 入口、账号上下文隔离与多工作区调度。
 */
export class Studio {
  /** 工作台主窗口实例（渲染 React UI，并作为原生 `WebContentsView` 的宿主）。 */
  readonly win: BrowserWindow
  private space: Space = 'browse'
  private pages: WindowPages
  /** 工作台前端入口 URL：开发态连 Vite 本地服务，生产态加载本地打包的 `index.html`。 */
  private readonly ui = development
    ? 'http://127.0.0.1:5173/'
    : pathToFileURL(join(root, 're-anchor-web', 'dist', 'index.html')).href
  private closing = false

  /**
   * 创建工作台主窗口并绑定 IPC 通道与窗口销毁清理逻辑。
   * @param origin 本地回环握手服务的源站地址（如 `http://127.0.0.1:<port>`），供浏览页绑定扩展 tabId。
   * @param hidden 是否以隐藏方式初始化窗口（用于 `--start-minimized` 或无头端到端测试）。
   */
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
      icon: join(assets, 're-anchor.png'),
      webPreferences: {
        sandbox: true,
        backgroundThrottling: !hidden,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        // 编译后当前文件位于 dist/app/studio.js，需回退一层定位 dist/preload/preload.js。
        preload: join(__dirname, '..', 'preload', 'preload.js'),
      },
    })
    if (process.platform === 'win32') {
      this.win.setAppDetails(
        taskbarDetails(
          join(assets, 're-anchor.ico'),
          app.getPath('userData'),
          process.execPath,
          app.isPackaged ? undefined : app.getAppPath(),
        ),
      )
    }
    if (!hidden) this.win.show()
    const wc = this.win.webContents
    // 工作台主文档禁止自行弹窗或跳转外部地址，防止钓鱼页面接管预加载 IPC 能力。
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    const handler = async (e: Electron.IpcMainInvokeEvent, method: string, payload: Input) => {
      // IPC 来源帧安全校验：必须是本主窗口的主框架且去掉 hash 后的 URL 精确等于工作台入口，
      // 从而彻底阻断沙箱快照 iframe（about:srcdoc）或异常页面伪造 studio:request。
      if (
        this.closing ||
        e.sender !== wc ||
        !e.senderFrame ||
        e.senderFrame !== wc.mainFrame ||
        e.senderFrame.url.split('#')[0] !== this.ui
      )
        throw Error('无法确认工作台来源')
      return this.dispatch(method, payload || {})
    }

    this.pages = this.newPages()
    wc.on('before-input-event', (event, input) => this.pages.shortcut(event, input))
    ipcMain.handle('studio:request', handler)
    this.win.on('closed', () => {
      this.closing = true
      ipcMain.removeHandler('studio:request')
      this.pages.close()
    })
  }

  /** 加载工作台前端页面入口。 */
  async start() {
    await this.win.loadURL(this.ui)
  }

  /** 开发模式下记录当前浏览地址并弹窗确认重启客户端。 */
  restartClient() {
    const location = this.pages.location()
    void restart(this.win, location).catch(() =>
      this.emit('service.error', { message: '无法记录当前页面，请退出后再启动客户端。' }),
    )
  }

  /** 创建新的 `WindowPages` 管理器，并通过引用相等守卫防止已重置的旧实例继续推送事件。 */
  private newPages() {
    const pages = new WindowPages(this.win, this.origin, (type, payload) => {
      if (pages === this.pages) this.emit(type, payload)
    })
    return pages
  }

  /** 在登出或登录失效时彻底关闭当前账号的所有原生视图与浏览器分区，并重建干净状态。 */
  private reset() {
    this.pages.close()
    this.space = 'browse'
    this.pages = this.newPages()
  }

  /** 向工作台主窗口推送事件；窗口正在关闭或已销毁时静默忽略。 */
  private emit(type: string, payload: unknown) {
    if (!this.closing && !this.win.isDestroyed())
      this.win.webContents.send('studio:event', { type, payload })
  }

  /**
   * 切换工作台空间（浏览与采集 / 访问策略），并同步原生视图挂载状态。
   * @param next 目标空间名称。
   */
  private switchWorkspace(next: Space) {
    if (!workspaces.has(next)) throw Error('工作区不存在')
    this.space = next
    this.pages.select(next)
  }

  /**
   * 统一分发工作台 IPC 请求，负责账号指令隔离、登录失效期间的清理容错以及 `asUser` 上下文校验。
   * @param method 指令名。
   * @param payload 指令参数对象。
   * @returns 指令执行结果。
   */
  async dispatch(method: string, payload: Input) {
    if (method.startsWith('account.')) {
      const result = await account(method, payload.name, () => {
        this.reset()
        this.emit('account.expired', {})
      })
      if (method === 'account.logout') this.reset()
      return result
    }
    // 登录过期时原生视图会早于 React 卸载旧工作区而关闭，放行收尾性的隐藏/清理命令避免误报。
    if (
      !signedIn() &&
      (((method === 'view.bounds' || method === 'devtools.bounds') && payload.visible === false) ||
        (method === 'devtools.toggle' && payload.open === false) ||
        (method === 'view.freeze' && payload.active === false) ||
        resetPreview(method, payload))
    )
      return
    const pages = this.pages
    return asUser(async () => {
      const result = await this.action(method, payload)
      // 异步执行期间若发生账号切换（pages 实例已被重建），拒绝将旧结果返回给新账号界面。
      if (pages !== this.pages) throw Error('账号已切换')
      return result
    })
  }

  /**
   * 在已通过登录校验的账号上下文内执行具体的工作台动作。
   * @param method 指令名。
   * @param payload 指令参数对象。
   * @returns 对应动作的返回值。
   */
  private async action(method: string, payload: Input) {
    const tabId = payload.tabId === undefined ? undefined : id(payload.tabId)
    const activation = payload.activation
    if (activation !== undefined && (!Number.isSafeInteger(activation) || activation < 0))
      throw Error('标签页代次无效')
    switch (method) {
      case 'view.resume':
        return consumeLocation()
      case 'view.recent':
        return this.pages.recentPage(id(payload.envId))
      case 'view.environment':
        return this.pages.useEnvironment(id(payload.envId))
      case 'tabs.list':
        return this.pages.list()
      case 'tabs.new':
        return this.pages.newTab(id(payload.envId))
      case 'tabs.select':
        return this.pages.selectTab(id(payload.id))
      case 'tabs.close':
        return this.pages.closeTab(id(payload.id))
      case 'ai.review':
        // 记录用户对 AI 草稿的采纳/拒绝/跳过结论（仅写脱敏诊断日志）。
        if (['accepted', 'rejected', 'skipped'].includes(payload.verdict))
          logAnalysis(id(payload.id), { phase: 'draft', outcome: payload.verdict })
        return
      case 'api': {
        const verb = payload.method || 'GET'
        const path = exposedPath(payload.path, verb)
        // 快照采集与 POST 之间仍可能切换标签页。仅对带采集作用域的发布做最后一次归属检查。
        if (
          verb === 'POST' &&
          path === '/captures' &&
          (tabId !== undefined || activation !== undefined)
        ) {
          const page = this.pages.current(tabId, activation)
          const url = page.wc.getURL()
          if (
            (payload.body?.blockPage === true &&
              (page.access.notice || page.wc.isLoadingMainFrame() || payload.body.url !== url)) ||
            (Array.isArray(payload.body?.targets) &&
              payload.body.targets.some((target: Input) => target.url !== url))
          )
            throw Error('页面已变化，本次草稿未提交。')
        }
        const result = await api(path, verb, payload.body)
        // 策略、规则、目标或采集数据发生写变更后，立即将最新策略重编译并下发到当前浏览页实时生效。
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
      case 'devtools.toggle':
        return this.pages.toggleDevTools(
          typeof payload.open === 'boolean' ? payload.open : undefined,
          tabId,
          activation,
        )
      case 'devtools.bounds':
        return this.pages.resizeDevTools(payload)
      case 'view.freeze':
        return this.pages.freeze(payload)
    }
    if (resetPreview(method, payload)) {
      return this.pages.resetPreview(method, payload)
    }
    if (this.space !== 'browse') throw Error('请先切换至浏览与采集')
    if (method === 'view.navigate') {
      return this.pages.navigate(
        id(payload.envId),
        payload.url,
        payload.reuse === true,
        tabId,
        activation,
      )
    }
    const page = this.pages.current(tabId, activation)
    const isActive = this.pages.activeCheck(page)
    const scoped = async <T>(operation: Promise<T>) => {
      const result = await operation
      if (!isActive()) throw Error('标签页已切换')
      return result
    }
    if (method === 'view.back') return page.access.go(-1)
    if (method === 'view.forward') return page.access.go(1)
    if (method === 'view.reload') {
      const blocked = page.access.notice
      if (!blocked) return page.wc.reload()
      await this.pages.syncPolicies()
      if (isActive() && page.access.notice === blocked) return page.navigate(blocked.url)
      return
    }
    if (page.access.notice) throw Error('访问受限页无法采集')
    await this.pages.waitActive(isActive)
    if (method === 'capture.attested')
      return scoped(page.attested(id(payload.evidenceId), payload.fingerprint))
    if (method === 'capture.choose' && this.space === 'browse') {
      // 本地行级澄清结果直接解析前再次校验 URL，防页面跳走后误解析。
      if (payload.url !== page.wc.getURL()) throw Error('页面已变化，请重新描述目标。')
      const name = String(payload.label).trim().slice(0, 80)
      return scoped(
        page.command('capture.resolve', {
          groups: [{ name, ids: [id(payload.id)] }],
          intent: name,
        }),
      )
    }
    if (method === 'capture.assist' && this.space === 'browse')
      return assist(page, payload as ConfigInput, isActive)
    if (method === 'selector.assist' && this.space === 'browse')
      return assistSelector(page, payload as SelectorAssistInput, isActive)
    if (captureCommands.has(method)) {
      // 强制将指纹匹配范围归一为当前页面实际 origin 与根路径，防止渲染层传入跨站范围。
      for (const fp of payload.fingerprints || [payload.fingerprint]) {
        if (!fp?.scope) continue
        fp.scope = {
          ...fp.scope,
          origin: new URL(page.wc.getURL()).origin,
          pathPrefix: '/',
        }
      }
      return scoped(page.command(method, payload))
    }
    throw Error('当前工作区没有开放该操作')
  }
}
