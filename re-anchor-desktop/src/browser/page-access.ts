import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Rule } from '../../../contracts/policy'
import { attachPageInterceptor, type PageInterceptor } from './page-interceptor'

type Denial = { reason: string; policyId?: string }
type Notice = Denial & { url: string; local: string }
const stopFile = pathToFileURL(join(__dirname, '../../stop.html')).href
const unavailable = '整页策略同步失败，已暂停网页访问。请检查服务连接后刷新重试。'
const invalid = '整页规则加载失败，已暂停所有网页访问。请检查规则是否符合 RE2 语法。'

// 统一处理策略状态、受限页和历史。导航拦截与匹配由标签自己的实现负责。
export class PageAccess {
  private readonly interceptor: PageInterceptor
  private rules: Rule[] = []
  private failure = ''
  private pending?: Notice
  private notices = new Map<string, Notice>()
  private attempt = 0
  blockedCount = 0

  constructor(
    private wc: WebContents,
    private error: (reason: string) => void,
  ) {
    this.interceptor = attachPageInterceptor(wc, (url, index) => {
      this.deny(url, this.decision(url, index) ?? { reason: '当前网址受到访问策略限制' })
    })
    // Stop every renderer-initiated navigation if the runtime cannot enforce
    // the snapshot. Programmatic loads and history are gated separately.
    const failClosed = (e: Electron.Event<{ url: string; isMainFrame: boolean }>) => {
      if (!this.failure || !e.isMainFrame) return
      e.preventDefault()
      this.deny(e.url, { reason: this.failure })
    }
    wc.on('will-navigate', failClosed)
    wc.on('will-redirect', failClosed)
    wc.on('did-navigate', (_event, url) => {
      if (this.pending?.local === url) this.pending = undefined
    })
  }

  get notice() {
    return this.pending ?? this.notices.get(this.wc.getURL())
  }

  private decision(url: string, matchedIndex?: number): Denial | undefined {
    if (!/^https?:/.test(url)) return
    if (this.failure) return { reason: this.failure }
    const index = matchedIndex ?? this.interceptor.match(url)
    if (index === -1) return
    const rule = this.rules[index]
    return rule
      ? { reason: '命中整页屏蔽规则「' + rule.name + '」', policyId: rule.policyId }
      : { reason: invalid }
  }

  // Never keep browsing with an obsolete snapshot after a failed policy refresh.
  unavailable() {
    if (this.wc.isDestroyed()) return
    this.failure = unavailable
    this.interceptor.replace(['.*'])
    if (!this.notice) {
      this.wc.stop()
      this.checkCommitted(this.wc.getURL())
    }
  }

  replace(rules: Rule[], handshake: string) {
    this.rules = rules
    const previous = this.failure
    try {
      this.failure = this.interceptor.replace(rules.map((r) => r.pattern)) ? '' : invalid
    } catch {
      this.failure = invalid
    }
    if (this.failure && previous !== this.failure) this.error(this.failure)
    if (this.failure && !this.notice) this.wc.stop()
    const url = this.wc.getURL()
    if (url !== handshake && !this.notice) this.checkCommitted(url)
  }

  // SPA/history and policy updates may never enter a network throttle.
  checkCommitted(url: string) {
    if (this.pending) return true
    const decision = this.decision(url)
    if (!decision) return false
    this.deny(url, decision)
    return true
  }

  begin(url: string) {
    this.attempt++
    this.pending = undefined
    if (!this.failure) return true
    this.deny(url, { reason: this.failure })
    return false
  }

  private deny(url: string, { reason, policyId }: Denial) {
    const attempt = ++this.attempt
    this.blockedCount++
    const detail = reason === invalid ? '#invalid' : reason === unavailable ? '#offline' : ''
    const local = stopFile + '?ticket=' + randomUUID() + detail
    const notice = { url, reason, policyId, local }
    this.pending = notice
    // Never re-enter Chromium synchronously from a NavigationThrottle. Keep
    // the original URL, including any query credentials, out of the stop URL.
    setImmediate(() => {
      if (this.wc.isDestroyed() || this.attempt !== attempt) return
      this.notices.set(local, notice)
      const history = this.wc.navigationHistory
      const keep = new Set([local])
      for (let i = 0; i < history.length(); i++) keep.add(history.getEntryAtIndex(i).url)
      for (const key of this.notices.keys()) if (!keep.has(key)) this.notices.delete(key)
      void this.wc.loadURL(local).catch(() => {
        if (this.wc.isDestroyed() || this.attempt !== attempt) return
        this.error('无法打开本地访问受限页，已关闭网页。')
        this.wc.close()
      })
    })
  }

  historyIndex(direction: -1 | 1) {
    const history = this.wc.navigationHistory
    for (
      let i = history.getActiveIndex() + direction;
      i >= 0 && i < history.length();
      i += direction
    ) {
      const url = history.getEntryAtIndex(i).url
      if (this.notices.has(url) || (/^https?:/.test(url) && !this.decision(url))) return i
    }
    return -1
  }

  go(direction: -1 | 1) {
    const index = this.historyIndex(direction)
    if (index < 0) return
    this.attempt++
    this.pending = undefined
    this.wc.navigationHistory.goToIndex(index)
  }
}
