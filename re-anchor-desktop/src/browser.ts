import { BrowserWindow, WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Route } from '../../contracts/relay'
import type { CaptureAttestation, FP } from '../../contracts/policy'
import { address, Emit, Input, until, sleep } from './common'
import { installNavigation } from './navigation'
import { cropArea, type ActiveTarget } from './policies'
import { BrowserProfile, log, sandbox } from './profile'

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

export class Page {
  tab?: number
  readonly view: WebContentsView
  private picking = false
  private openedImages = new Map<string, { viewport?: string }>()
  private selectTargets?: (url: string) => ActiveTarget[]
  private applied = ''
  private generation = 0
  get wc() {
    return this.view.webContents
  }
  get main() {
    return this.profile.routes.get(this.tab + '/0')
  }
  constructor(
    readonly profile: BrowserProfile,
    private emit: Emit,
  ) {
    profile.attach(this)
    this.view = new WebContentsView({
      webPreferences: {
        ...sandbox,
        session: profile.session,
        backgroundThrottling: false,
      },
    })
    installNavigation(this.wc, {
      canFollow: () =>
        !this.picking &&
        this.view.getVisible() &&
        BrowserWindow.getAllWindows().some((window) =>
          window.contentView.children.includes(this.view),
        ),
    })
    this.wc.on('will-prevent-unload', (e) => e.preventDefault())
    this.wc.on('did-start-loading', () => {
      this.openedImages.clear()
      this.changed()
    })
    this.wc.on('did-stop-loading', () => this.changed())
    this.wc.on('page-title-updated', () => this.changed())
    this.wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) {
        this.changed()
        this.visited()
      }
    })
    this.wc.on('did-navigate', () => this.changed())
    this.wc.on('did-finish-load', () => this.visited())
    this.wc.on('console-message', ({ message }) => log('网页', message))
  }
  private visited() {
    if (!this.wc.isDestroyed())
      this.emit('view.visited', { url: this.wc.getURL(), title: this.wc.getTitle() })
  }
  changed() {
    if (this.wc.isDestroyed()) return
    this.refreshPolicy()
    this.emit('view.changed', {
      url: this.wc.getURL(),
      title: this.wc.getTitle(),
      loading: this.wc.isLoadingMainFrame(),
      canGoBack: this.wc.navigationHistory.canGoBack(),
      canGoForward: this.wc.navigationHistory.canGoForward(),
    })
  }
  async bind(origin: string) {
    const handshake = origin + '/handshake?nonce=' + randomUUID()
    await this.wc.loadURL(handshake)
    // The extension handshake is internal and must never appear as a Back destination.
    this.wc.once('did-navigate', () => this.wc.navigationHistory.clear())
    this.tab = await until(
      () =>
        [...this.profile.routes.values()].find((r) => r.url === handshake && r.frame === 0)?.tab,
      9000,
      '内置扩展未连接页面',
    )
  }
  async navigate(url: string) {
    const previousEpoch = this.main?.documentEpoch
    const oldUrl = this.wc.getURL().split('#')[0]
    const target = address(url)
    await this.wc.loadURL(target).catch((error) => {
      if (error.code !== 'ERR_ABORTED') throw error
    })
    await until(
      () => {
        const route = this.main
        const sameDocument = oldUrl === url.split('#')[0]
        if (route && (sameDocument || route.documentEpoch !== previousEpoch)) return route
      },
      9000,
      '当前页面无法连接扩展',
    )
    this.changed()
  }

  policies(select: (url: string) => ActiveTarget[]) {
    this.selectTargets = select
    this.applied = ''
    this.refreshPolicy()
  }

  private refreshPolicy() {
    const route = this.main
    if (!route || !this.selectTargets || this.wc.isDestroyed()) return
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

  sync(route: Route) {
    if (!route.frame) this.refreshPolicy()
    if (this.picking) void this.profile.send(route, 'capture.pick').catch((e) => log(e.message))
  }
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
  private rememberOpening(evidenceId: string) {
    const image: { viewport?: string } = {}
    this.openedImages.set(evidenceId, image)
    if (this.openedImages.size > 40)
      this.openedImages.delete(this.openedImages.keys().next().value!)
    // Start capture while the pointer is still in the guest. Discard the image if the
    // compositor returns after the instance has closed or the view has changed.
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

  async viewport() {
    // On Windows a just-resized native view can temporarily have no compositor surface.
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
  async command(method: string, payload: Input = {}): Promise<Input> {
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
  close() {
    this.profile.detach(this)
    if (!this.wc.isDestroyed()) this.wc.close()
  }
}
