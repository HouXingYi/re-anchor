import type { Session, WebContents, WebRequestFilter } from 'electron'
import { RE2JS } from 're2js'
import type { OnBlocked, PageInterceptor } from './page-interceptor'

type Guard = (url: string) => boolean
const sessions = new WeakMap<Session, Map<number, Guard>>()
const mainDocuments: WebRequestFilter = {
  urls: ['http://*/*', 'https://*/*'],
  types: ['mainFrame'],
}

// Electron 每个 Session 的同类 webRequest 事件只保留最后一个监听器。
// 统一分发给发起请求的标签，保持其他标签、扩展中继和子框架独立。
function guardsFor(session: Session) {
  const existing = sessions.get(session)
  if (existing) return existing
  const guards = new Map<number, Guard>()
  const intercept = (
    details: Electron.OnBeforeRequestListenerDetails | Electron.OnHeadersReceivedListenerDetails,
    done: (response: { cancel: boolean }) => void,
  ) => {
    const id = details.webContentsId ?? details.webContents?.id
    const guard = id === undefined ? undefined : guards.get(id)
    done({ cancel: guard?.(details.url) ?? false })
  }
  session.webRequest.onBeforeRequest(mainDocuments, intercept)
  // 请求发出后策略仍可能变化，响应提交之前用最新快照复核。
  session.webRequest.onHeadersReceived(mainDocuments, intercept)
  sessions.set(session, guards)
  return guards
}

export function electronInterceptor(wc: WebContents, blocked: OnBlocked): PageInterceptor {
  let rules: RE2JS[] | undefined = []
  const match = (url: string) => rules?.findIndex((rule) => rule.test(url)) ?? -2
  const { session, id } = wc
  const guards = guardsFor(session)
  guards.set(id, (url) => {
    const index = match(url)
    if (index === -1) return false
    // 只 cancel 会提交 ERR_BLOCKED_BY_CLIENT 错误页，可能使随后加载的 stop.html 失败。
    wc.stop()
    blocked(url, index)
    return true
  })
  wc.once('destroyed', () => {
    guards.delete(id)
    if (guards.size) return
    session.webRequest.onBeforeRequest(null)
    session.webRequest.onHeadersReceived(null)
    sessions.delete(session)
  })

  return {
    match,
    replace(patterns) {
      // 先使旧快照失效。任一表达式无效时，整份新快照都不能用于放行。
      rules = undefined
      if (patterns.includes('')) return false
      try {
        rules = patterns.map((pattern) => RE2JS.compile(pattern))
        return true
      } catch {
        return false
      }
    },
  }
}
