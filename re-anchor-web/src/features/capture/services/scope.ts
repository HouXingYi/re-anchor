import { invoke } from '../../../lib/bridge'

/** Page-scoped RPC，保留旧单页调用入口，避免异步操作误投到新激活标签。 */
export function tabInvoke<T = void>(
  tabId: string | undefined,
  method: string,
  payload?: object,
  activation?: number,
) {
  if (tabId !== undefined)
    return invoke<T>(method, { ...payload, tabId, ...(activation !== undefined && { activation }) })
  return payload === undefined ? invoke<T>(method) : invoke<T>(method, payload)
}
