/**
 * @file 原生内置浏览页封装模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 封装单个客体网页 `WebContentsView` 的完整生命周期与能力：
 * 1. 通过本地 `/handshake?nonce=...` 文档将 `WebContentsView` 与扩展内容脚本上报的 Chromium `tabId` 精确绑定，并清理握手历史。
 * 2. 管理网页导航、状态推送（`view.changed` / `view.visited`）、按 URL 与文档代次实时下发屏蔽策略（`policy.apply`）。
 * 3. 处理元素点选采集、悬浮面板展开瞬间的视口抢拍与现场核验（`attested`）、完整视口截图重试以及带局部裁切的冻结快照生成（`capture.snapshot`）。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（控制客体网页 `WebContentsView` 并经 `BrowserProfile` 桥接扩展内容脚本）。
 * - 上游调用方：`browser/window-pages.ts`（持有并管理当前 `Page`）、`app/studio.ts`、`ai/configure.ts`、`testing/smoke.ts`、`testing/workbench-test.ts`。
 * - 下游依赖：`browser/profile.ts`（隔离 Session 与扩展 RPC）、`browser/navigation.ts`（导航守卫）、`app/policies.ts`（截图裁剪与生效目标类型）、`shared/common.ts`。
 */
import { BrowserWindow, WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Route } from '../../../contracts/relay'
import type { CaptureAttestation, FP, Rule } from '../../../contracts/policy'
import { address, Emit, Input, until, sleep } from '../shared/common'
import { PageAccess } from './page-access'
import { installNavigation, type Link } from './navigation'
import { cropArea, type ActiveTarget } from '../app/policies'
import { BrowserProfile, log, sandbox } from './profile'

/** 允许直接向工作台前端透传的扩展侧页面事件白名单。 */
const pageEvents = new Set([
  'capture.picked',
  'policy.status',
  'matcher.changed',
  'matcher.stale',
  'matcher.blocked',
  'capture.warning',
  'capture.error',
  'capture.cancelled',
])

/**
 * 内置浏览器单页抽象：将 Electron 原生 `WebContentsView` 与扩展侧 `tabId`/文档路由统一封装。
 */
export class Page {
  /** 通过握手确认的 Chromium 扩展标签页 ID（`bind()` 成功后赋值）。 */
  tab?: number
  /** 挂载到工作台窗口内容区的原生浏览视图。 */
  readonly view: WebContentsView
  readonly access: PageAccess
  private handshake = ''
  private picking = false
  /** 按 `evidenceId` 暂存悬浮面板被点选瞬间抢拍的视口图（上限 40 条 FIFO），供面板收起后仍可核验与送审 AI。 */
  private openedImages = new Map<string, { viewport?: string }>()
  private selectTargets?: (url: string) => ActiveTarget[]
  /** 最近一次已下发给扩展的策略签名（`"<documentEpoch> <url>"`），用于去重避免重复应用。 */
  private applied = ''
  private generation = 0
  private closed = false

  /** 快捷获取底层 `WebContents` 对象。 */
  get wc() {
    return this.view.webContents
  }

  /** 获取当前页面顶层主框架（`frame === 0`）对应的最新扩展文档路由。 */
  get main() {
    return this.profile.routes.get(this.tab + '/0')
  }

  /**
   * 在指定的隔离浏览器环境中创建 `WebContentsView`，安装导航守卫并监听页面生命周期事件。
   * @param profile 所属工作区环境的 `BrowserProfile`。
   * @param emit 向宿主（`WindowPages`）上报页面事件与状态变更的回调。
   */
  constructor(
    readonly profile: BrowserProfile,
    private emit: Emit,
    openTab?: (link: Link) => Promise<void>,
  ) {
    this.view = new WebContentsView({
      webPreferences: {
        ...sandbox,
        session: profile.session,
        backgroundThrottling: false,
      },
    })
    this.access = new PageAccess(this.wc, (message) => this.emit('service.error', { message }))
    profile.attach(this)
    this.wc.once('destroyed', () => {
      this.closed = true
      profile.detach(this)
    })
    // 安装导航与弹窗守卫：点选采集期间、视图隐藏或未挂载到任何窗口时禁止自动跟随新标签。
    installNavigation(this.wc, {
      canFollow: () =>
        !this.picking &&
        this.view.getVisible() &&
        BrowserWindow.getAllWindows().some((window) =>
          window.contentView.children.includes(this.view),
        ),
      openTab,
    })
    // 阻止客体网页通过 beforeunload 阻塞关闭或跳转。
    this.wc.on('will-prevent-unload', (e) => e.preventDefault())
    this.wc.on('did-start-loading', () => {
      this.openedImages.clear()
      this.changed()
    })
    this.wc.on('did-stop-loading', () => this.changed())
    this.wc.on('page-title-updated', () => this.changed())
    this.wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) {
        if (this.access.checkCommitted(_url)) return
        this.changed()
        this.visited()
      }
    })
    this.wc.on('did-navigate', (_event, url) => {
      if (url !== this.handshake && this.access.checkCommitted(url)) return
      this.changed()
    })
    this.wc.on('did-finish-load', () => this.visited())
    this.wc.on('console-message', ({ message }) => log('网页', message))
  }

  /** 通知宿主记录当前已访问完成的页面地址与标题（用于最近浏览记录）。 */
  private visited() {
    if (!this.wc.isDestroyed() && !this.access.notice && this.wc.getURL() !== this.handshake)
      this.emit('view.visited', { url: this.wc.getURL(), title: this.wc.getTitle() })
  }

  /** 刷新生效屏蔽策略并向工作台广播地址栏状态（URL、标题、加载态、前进后退可用性）。 */
  changed() {
    if (this.wc.isDestroyed()) return
    const notice = this.access.notice
    if (!notice) this.refreshPolicy()
    this.emit('view.changed', {
      url: notice?.url ?? this.wc.getURL(),
      blocked: notice?.reason,
      blockedPolicyId: notice?.policyId,
      title: notice ? '访问受限' : this.wc.getTitle(),
      loading: this.wc.isLoadingMainFrame(),
      canGoBack: this.access.historyIndex(-1) >= 0,
      canGoForward: this.access.historyIndex(1) >= 0,
    })
  }

  /**
   * 加载带一次性随机 `nonce` 的本地 `/handshake` 文档，等待扩展内容脚本向中继上报该 URL 的 `hello` 路由，
   * 从而精确绑定当前 `WebContentsView` 的 Chromium `tabId`。
   * @param origin `handshake.ts` 启动的本地回环握手服务源站。
   * @throws 9 秒内未收到内置扩展握手回报时抛出超时错误。
   */
  async bind(origin: string) {
    const handshake = origin + '/handshake?nonce=' + randomUUID()
    this.handshake = handshake
    await this.wc.loadURL(handshake)
    // 内部握手页绝不能残留到浏览器的「后退」历史栈中，首次真实导航后立即清空历史。
    this.wc.once('did-navigate', () => this.wc.navigationHistory.clear())
    this.tab = await until(
      () =>
        [...this.profile.routes.values()].find((r) => r.url === handshake && r.frame === 0)?.tab,
      9000,
      '内置扩展未连接页面',
    )
  }

  /**
   * 校验并导航到目标网页地址，等待新文档（或同文档 hash 跳转）完成扩展内容脚本连接。
   * @param url 目标 HTTP/HTTPS 网页地址。
   * @throws URL 非法、导航失败（排除被后续跳转打断的 `ERR_ABORTED`）或 9 秒内扩展未连接时抛出错误。
   */
  async navigate(url: string, referrer?: Link['referrer']) {
    const previousEpoch = this.main?.documentEpoch
    const oldUrl = this.wc.getURL().split('#')[0]
    const target = address(url)
    const count = this.access.blockedCount
    if (!this.access.begin(target)) {
      this.changed()
      return
    }
    await this.wc
      .loadURL(target, referrer ? { httpReferrer: referrer } : undefined)
      .catch((error) => {
        if (count === this.access.blockedCount && error.code !== 'ERR_ABORTED') throw error
      })
    // 等待扩展内容脚本对目标文档完成新代次（documentEpoch）握手；若仅为同文档 hash 变更则允许沿用当前代次。
    await until(
      () => {
        if (this.wc.isDestroyed() || count !== this.access.blockedCount) return true
        const route = this.main
        const sameDocument = oldUrl === target.split('#')[0]
        if (route && (sameDocument || route.documentEpoch !== previousEpoch)) return route
      },
      9000,
      '当前页面无法连接扩展',
    )
    this.changed()
  }

  /**
   * 更新当前页面的策略筛选器并强制重新下发屏蔽规则。
   * @param select 由 `compilePolicies()` 编译得到的 URL 规则匹配函数。
   */
  policies(select: ((url: string) => ActiveTarget[]) & { pageRules?: Rule[] }) {
    this.access.replace(select.pageRules ?? [], this.handshake)
    this.selectTargets = select
    this.applied = ''
    this.changed()
  }

  /**
   * 按当前 `documentEpoch + url` 签名增量刷新扩展侧生效的屏蔽目标列表。
   * 若签名未变则跳过；若下发失败且仍是最新一代次请求，则清除签名并向工作台上报错误。
   */
  private refreshPolicy() {
    const route = this.main
    if (!route || !this.selectTargets || this.wc.isDestroyed() || this.access.notice) return
    const url = this.wc.getURL()
    const signature = route.documentEpoch + ' ' + url
    if (this.applied === signature || !url.startsWith('http')) return
    this.applied = signature
    const targets = this.selectTargets(url)
    const generation = ++this.generation
    void this.profile.send(route, 'policy.apply', { targets, url }).catch((e) => {
      if (generation === this.generation) {
        this.applied = ''
        if (this.main === route)
          this.emit('service.error', { message: '无法更新屏蔽规则，' + e.message })
      }
    })
  }

  /**
   * 响应某文档帧（主框架或子 iframe）发来的 `hello` 握手：
   * - 主框架同步屏蔽策略；
   * - 若当前正处于点选模式，则自动为新接入/重连的子框架补发 `capture.pick`。
   * @param route 刚完成握手的文档路由。
   */
  sync(route: Route) {
    if (!route.frame) this.refreshPolicy()
    if (this.picking) void this.profile.send(route, 'capture.pick').catch((e) => log(e.message))
  }

  /**
   * 接收并处理扩展内容脚本上报的页面事件。
   * 当处于点选态并收到 `capture.picked` 或 `capture.cancelled` 时，立即结束全框架点选，并在点选命中时抢拍悬浮现场截图。
   * @param type 扩展事件名称。
   * @param payload 事件载荷。
   */
  onEvent(type: string, payload: unknown) {
    if (type === 'capture.picked' || type === 'capture.cancelled') {
      if (!this.picking) return
      const evidenceId = (payload as { evidenceId?: string } | null)?.evidenceId
      if (type === 'capture.picked' && evidenceId) this.rememberOpening(evidenceId)
      void this.command(type === 'capture.picked' ? 'capture.stop' : 'capture.cancel').catch(
        () => {},
      )
    }
    if (type === 'policy.error')
      this.emit('service.error', { message: '有一条元素指纹无法应用，请检查其选择器和范围。' })
    if (pageEvents.has(type)) this.emit(type, payload)
  }

  /**
   * 在用户刚点中悬浮面板且指针尚未移出客体页面时，抢先捕获一帧视口截图，
   * 待截屏返回后再核验该悬浮现场依然处于展开可见状态才予以保留，避免存下已收起的错误画面。
   * @param evidenceId 扩展侧签发的悬浮现场证据 ID。
   */
  private rememberOpening(evidenceId: string) {
    const image: { viewport?: string } = {}
    this.openedImages.set(evidenceId, image)
    if (this.openedImages.size > 40)
      this.openedImages.delete(this.openedImages.keys().next().value!)
    // 趁鼠标还在客体视图内发起截屏；如果合成器返回时悬浮面板已经收起或页面已切走，则丢弃该图。
    void this.wc
      .capturePage()
      .then(async (frame) => {
        if (frame.isEmpty() || this.openedImages.get(evidenceId) !== image) return
        const proof = await this.attested(evidenceId)
        if (proof.visible && this.openedImages.get(evidenceId) === image)
          image.viewport = 'data:image/jpeg;base64,' + frame.toJPEG(80).toString('base64')
      })
      .catch(() => {})
  }

  /**
   * 向扩展核验指定 `evidenceId` 对应的悬浮现场是否仍然有效、唯一匹配且文档未发生切换，
   * 并附带采集瞬间留存的视口截图。
   * @param evidenceId 悬浮现场证据 ID。
   * @param fingerprint 可选的待复核元素指纹。
   * @returns 附带当前 `url` 与可选 `viewport` 截图的核验凭证 `CaptureAttestation`。
   * @throws 页面未就绪、扩展无法核验、文档代次/URL 已变更或命中数不唯一时抛出错误。
   */
  async attested(evidenceId: string, fingerprint?: FP): Promise<CaptureAttestation> {
    const route = this.main
    if (!route || this.wc.isDestroyed()) throw Error('网页尚未就绪，请重新打开页面。')
    const url = this.wc.getURL()
    let proof: CaptureAttestation
    try {
      proof = (await this.command('capture.attested', {
        id: evidenceId,
        fingerprint,
      })) as CaptureAttestation
    } catch (error) {
      throw Error('采集时的悬浮目标已无法核验，请重新展开并点选。', { cause: error })
    }
    // 严格核对文档代次、URL、证据 ID 以及单目标精确命中（decision === 'matched' 且 count === 1）。
    if (
      this.wc.isDestroyed() ||
      this.main?.documentEpoch !== route.documentEpoch ||
      this.wc.getURL() !== url ||
      proof.pick.evidenceId !== evidenceId ||
      proof.report.decision !== 'matched' ||
      proof.report.count !== 1 ||
      proof.snapshot.expected.length !== 1
    )
      throw Error('悬浮目标的现场已变化，请重新展开并点选。')
    const viewport = this.openedImages.get(evidenceId)?.viewport
    return { ...proof, snapshot: { ...proof.snapshot, url, ...(viewport && { viewport }) } }
  }

  /**
   * 捕获当前原生浏览视图的可见视口位图（针对 Windows 刚调整大小时合成器表面短暂为空的问题做最多三次递增重试）。
   * @returns 非空的 Electron `NativeImage`。
   * @throws 重试后依然无法获取有效位图时抛出错误。
   */
  async viewport() {
    // Windows 下刚改变尺寸的原生子视图可能短暂缺少合成器表面，通过逐次等待并触发重绘恢复。
    for (const delay of [0, 80, 240]) {
      if (delay) {
        await sleep(delay)
        this.wc.invalidate()
      }
      const image = await this.wc.capturePage().catch(() => undefined)
      if (image && !image.isEmpty()) return image
    }
    throw Error('无法读取页面截图，请恢复窗口后重试')
  }

  /**
   * 向页面扩展执行控制命令：
   * - `capture.pick` / `capture.stop` / `capture.cancel`：广播到本标签页下所有已连接框架（含跨源 iframe），并在开始点选时聚焦客体视图以支持 F8 等快捷键；
   * - `capture.snapshot`：并发获取 DOM 冻结快照与原生视口截图，并在文档未变更前提下按缩放倍率裁切目标局部图；
   * - 其余命令直接发送至顶层主框架路由。
   * @param method 扩展命令名。
   * @param payload 命令载荷，默认空对象。
   * @returns 命令执行结果对象。
   */
  async command(method: string, payload: Input = {}): Promise<Input> {
    if (this.access.notice) {
      this.picking = false
      if (['capture.stop', 'capture.cancel', 'matcher.clear'].includes(method)) return {}
      throw Error('访问受限页无法采集')
    }
    if (['capture.stop', 'capture.cancel', 'capture.pick'].includes(method)) {
      this.picking = method === 'capture.pick'
      const frames = [...this.profile.routes.values()].filter((frame) => frame.tab === this.tab)
      if (this.picking && !frames.length) throw Error('页面尚未连接')
      await Promise.all(frames.map((r) => this.profile.send(r, method, payload)))
      if (
        this.picking &&
        this.view.getVisible() &&
        !this.wc.isDestroyed() &&
        BrowserWindow.getFocusedWindow()?.contentView.children.includes(this.view)
      )
        this.wc.focus()
      return {}
    }
    const route = this.main
    if (!route) throw Error('页面尚未就绪')
    if (method === 'capture.snapshot') {
      const url = this.wc.getURL()
      const [snapshot, image] = await Promise.all([
        this.profile.send(route, method, payload),
        this.viewport(),
      ])
      // 并发取快照和截图期间若发生页面跳走或重载，拒绝混用新旧文档的数据。
      if (this.main !== route || url !== this.wc.getURL()) throw Error('页面已经改变，请重新点选')
      const size = image.getSize()
      const zoom = this.wc.getZoomFactor()
      const area = snapshot.rect && cropArea(snapshot.rect, size, zoom)
      const jpg = (part: Electron.NativeImage) =>
        'data:image/jpeg;base64,' + part.toJPEG(85).toString('base64')
      return {
        ...snapshot,
        url,
        viewport: image.isEmpty() ? undefined : jpg(image),
        crop: area ? jpg(image.crop(area)) : undefined,
      }
    }
    return this.profile.send(route, method, payload)
  }

  /** 从所属浏览器环境解绑并关闭底层 `WebContents`。 */
  close() {
    if (this.closed) return
    this.closed = true
    this.profile.detach(this)
    if (!this.wc.isDestroyed()) this.wc.close()
  }
}
