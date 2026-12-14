import type { Workspace } from './contracts'

export type WireEvent = { type: string; payload: unknown }

export interface StudioBridge {
  request(method: string, payload?: unknown): Promise<unknown>
  subscribe(listener: (event: WireEvent) => void): () => void
}
declare global {
  interface Window {
    reAnchor?: StudioBridge
  }
}

export const standalone = !globalThis.window?.reAnchor
let bridge = globalThis.window?.reAnchor
export async function connect() {
  if (!bridge && import.meta.env.DEV) bridge = (await import('./demo/bridge')).demoBridge
  if (!bridge) throw Error('未连接桌面工作台，请从 Re:Anchor 客户端启动。')
}

export const invoke = async <T = void>(method: string, payload: unknown = {}) =>
  (await bridge!.request(method, payload)) as T
export const subscribe = (listener: (event: WireEvent) => void) => bridge!.subscribe(listener)

export const api = <T = void>(path: string, method = 'GET', body?: unknown) =>
  invoke<T>('api', { path, method, ...(body === undefined ? {} : { body }) })

export const hideView = () =>
  invoke('view.bounds', { x: 0, y: 0, width: 0, height: 0, visible: false })

export const setWorkspace = (workspace: Workspace) => invoke('workspace.set', { workspace })

export function fault(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .slice(0, 400)
}

export async function clipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    throw Error('剪贴板不可用，请选中文本后按 Ctrl+C')
  }
}

export async function stopPreview() {
  await Promise.allSettled([invoke('matcher.block', { enabled: false }), invoke('matcher.clear')])
}
