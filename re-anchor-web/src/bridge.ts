import type { AIResult, Workspace } from './model'

export type WireEvent = { type: string; payload: unknown }
export interface StudioBridge {
  request(method: string, payload?: unknown): Promise<unknown>
  subscribe(listener: (event: WireEvent) => void): () => void
}
declare global {
  interface Window { reAnchor?: StudioBridge }
}
export const standalone = !window.reAnchor
let bridge = window.reAnchor
export async function connect() {
  if (!bridge && import.meta.env.DEV) bridge = (await import('./demo')).demoBridge
  if (!bridge) throw Error('未连接桌面工作台，请从 Re:Anchor 客户端启动。')
}
export const invoke = async <T = void>(method: string, payload: unknown = {}) =>
  await bridge!.request(method, payload) as T
export const subscribe = (listener: (event: WireEvent) => void) => bridge!.subscribe(listener)
export const api = <T = void>(path: string, method = 'GET', body?: unknown) =>
  invoke<T>('api', { path, method, ...(body === undefined ? {} : { body }) })
export const hideView = () => invoke('view.bounds', { x: 0, y: 0, width: 0, height: 0, visible: false })
export const setWorkspace = (workspace: Workspace) => invoke('workspace.set', { workspace })
export function fault(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 400)
}
type Job = { id: string; jobId: string; turn: number; mode?: string; status: string; result?: AIResult; errorCode?: string }
export async function ask(operation: string, context: unknown, signal?: AbortSignal, runId?: string, prior?: AIResult): Promise<AIResult> {
  const start = performance.now()
  const previous = prior?.job
  let job = previous?.operation === operation
    ? await api<Job>('/ai-jobs/' + previous.id + '/turns', 'POST', {
      turn: previous.turn, context, ...(previous.toolCallId ? { toolCallId: previous.toolCallId } : {}),
    })
    : await api<Job>('/ai-jobs', 'POST', { operation, context, ...(runId ? { runId } : {}) })
  const path = '/ai-jobs/' + (job.jobId || job.id)
  while (['RUNNING', 'QUEUED', 'PENDING'].includes(job.status)) {
    if (signal?.aborted || performance.now() - start > 36000) {
      void api(path + '/cancel', 'POST', {}).catch(() => {})
      throw Error(signal?.aborted ? '已取消分析' : '分析超时，当前草稿已保留')
    }
    await new Promise((resolve) => window.setTimeout(resolve, 550))
    job = await api<Job>(path)
  }
  if (!job.result) throw Error(job.errorCode || '暂时无法获得建议，请继续手动调整')
  const waiting = ['WAITING_USER', 'WAITING_PREVIEW'].includes(job.status)
  return { ...job.result, mode: job.result.mode || job.mode, job: waiting
    ? { id: job.jobId || job.id, operation, turn: job.turn, toolCallId: job.result.toolCallId }
    : undefined }
}
export async function clipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    throw Error('剪贴板不可用，请选中文本后按 Ctrl+C')
  }
}
