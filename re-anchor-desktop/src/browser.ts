import { WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Route } from '../../contracts/relay'
import { address, Emit, Input, until } from './common'
import { BrowserProfile, log, partition, sandbox } from './profile'

const captureCommands = new Set(['capture.start', 'capture.stop', 'capture.pick', 'capture.cancel'])
const pageEvents = new Set([
  'capture.picked',
  'capture.step',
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
  private recording = false
  private picking = false
  get wc() {
    return this.view.webContents
  }
  get main() {
    return this.profile.routes.get(this.tab + '/0')
  }
  constructor(
    readonly profile: BrowserProfile,
    readonly readonlyMode: boolean,
    private emit: Emit,
  ) {
    profile.attach(this)
    this.view = new WebContentsView({
      webPreferences: {
        ...sandbox,
        session: partition(profile.env),
        backgroundThrottling: false,
        disableDialogs: readonlyMode,
      },
    })
    this.wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    const check = (e: Electron.Event, url: string) => {
      try {
        address(url)
      } catch {
        e.preventDefault()
      }
    }
    this.wc.on('will-navigate', check)
    this.wc.on('will-redirect', check)
    if (readonlyMode) {
      this.wc.on('before-input-event', (e) => e.preventDefault())
      this.wc.on('before-mouse-event', (e) => e.preventDefault())
    }
    this.wc.on('will-prevent-unload', (e) => e.preventDefault())
    this.wc.on('did-start-loading', () => this.changed())
    this.wc.on('did-stop-loading', () => this.changed())
    this.wc.on('page-title-updated', () => this.changed())
    this.wc.on('did-navigate-in-page', () => this.changed())
    this.wc.on('console-message', ({ message }) => log('网页', message))
  }
  changed() {
    if (this.wc.isDestroyed()) return
    this.emit('view.changed', {
      url: this.wc.getURL(),
      title: this.wc.getTitle(),
      loading: this.wc.isLoadingMainFrame(),
    })
  }
  async bind(origin: string) {
    const handshake = origin + '/handshake?nonce=' + randomUUID()
    await this.wc.loadURL(handshake)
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
    await this.wc.loadURL(address(url))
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
  sync(route: Route) {
    void (async () => {
      if (this.recording) await this.profile.send(route, 'capture.start')
      if (this.picking) await this.profile.send(route, 'capture.pick')
    })().catch((error) => log('采集状态同步失败', error.message))
  }
  onEvent(type: string, payload: unknown) {
    if (type === 'capture.picked' || type === 'capture.cancelled') {
      if (!this.picking) return
      void this.command(type === 'capture.picked' ? 'capture.stop' : 'capture.cancel').catch(
        () => {},
      )
    }
    if (type === 'capture.step' && !this.recording) return
    if (pageEvents.has(type)) this.emit(type, payload)
  }
  async command(method: string, payload: Input = {}) {
    if (!this.main) throw Error('页面尚未就绪')
    if (!captureCommands.has(method)) return this.profile.send(this.main, method, payload)
    return this.broadcastCapture(method, payload)
  }
  private async broadcastCapture(method: string, payload: Input) {
    if (this.readonlyMode) throw Error('回放页面禁止采集')
    if (method === 'capture.start') this.recording = true
    if (method === 'capture.stop') this.picking = false
    if (method === 'capture.pick') this.picking = true
    if (method === 'capture.cancel') this.picking = false
    const frames = [...this.profile.routes.values()].filter((r) => r.tab === this.tab)
    // The content script flushes a pending post-action observation before
    // acknowledging stop. Keep accepting it until all frames have replied.
    try {
      return (await Promise.all(frames.map((r) => this.profile.send(r, method, payload))))[0]
    } finally {
      if (method === 'capture.stop') this.recording = false
    }
  }
  close() {
    this.profile.detach(this)
    if (!this.wc.isDestroyed()) this.wc.close()
  }
}
