import type { WebContents } from 'electron'

/** 每个业务标签持有独立快照。匹配结果沿用内核约定，-1 放行，其他值为首条命中索引或错误码。 */
export interface PageInterceptor {
  replace(patterns: string[]): boolean
  match(url: string): number
}
export type OnBlocked = (url: string, index?: number) => void

type NativePage = WebContents & {
  on(event: 'page-access-blocked', listener: (event: { url: string }) => void): WebContents
  setPageAccessRules(patterns: string[]): boolean
  matchPageAccessRule(url: string): number
}

/** 创建时只选择一次。原生规则加载失败时仍由原生路径拒绝访问，不能降级绕过。 */
export function attachPageInterceptor(wc: WebContents, blocked: OnBlocked): PageInterceptor {
  const api = wc as NativePage
  if (
    typeof api.setPageAccessRules !== 'function' ||
    typeof api.matchPageAccessRule !== 'function'
  ) {
    // 原生路径不加载兼容模块或 RE2JS，也不占用 Session 的 webRequest 监听器。
    const { electronInterceptor } =
      require('./electron-page-interceptor') as typeof import('./electron-page-interceptor')
    return electronInterceptor(wc, blocked)
  }

  api.on('page-access-blocked', ({ url }) => blocked(url))
  return {
    replace: (patterns) => api.setPageAccessRules(patterns),
    match: (url) => api.matchPageAccessRule(url),
  }
}
