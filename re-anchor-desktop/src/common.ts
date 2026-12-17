import {
  beginAnalysis,
  decodeReceipt,
  logAnalysis,
  type AnalysisCall,
} from './analysis-diagnostics'
import { modelFailure } from './model-failure'
import { send } from './account'
import { join } from 'node:path'
export const appId = 'io.reanchor.desktop'
export const root = join(__dirname, '..', '..')
export type Input = Record<string, any>
export type Space = 'browse' | 'policies'
export type Emit = (type: string, payload: unknown) => void
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function id(value: unknown) {
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) throw Error('标识无效')
  return value
}
export function address(value: string) {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 8192)
    throw Error('请输入不含账号密码的 HTTP 或 HTTPS 地址')
  return url.href
}

const apiMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const allowedResources = new Set([
  'health',
  'capabilities',
  'workspace',
  'bookmarks',
  'studio',
  'policies',
  'rules',
  'targets',
  'captures',
])

export function exposedPath(path: string, method: string) {
  if (
    typeof path !== 'string' ||
    !apiMethods.has(method) ||
    !/^\/[\w-]+(\/[\w-]+)*(\?[\w%=&+.,:-]+)?$/.test(path)
  )
    throw Error('未开放此操作')
  const resource = path.split('?')[0].split('/')[1]
  if (!allowedResources.has(resource)) throw Error('未开放此操作')
  return path
}
export async function api(
  path: string,
  method = 'GET',
  body?: unknown,
  call?: AnalysisCall,
): Promise<any> {
  const entry = path === '/analyze' ? (call ?? beginAnalysis()) : undefined
  let response: Response | undefined
  let code: string | undefined
  try {
    response = await send(path, method, body, entry?.id)
    const data = await response.text()
    const result = data ? JSON.parse(data) : null
    code = result?.code
    if (!response.ok)
      throw Error(result?.message || result?.code || '服务请求失败 ' + response.status)
    if (entry) {
      logAnalysis(entry.id, {
        phase: 'response',
        status: response.status,
        result: ['found', 'absent', 'clarify', 'update'].includes(result?.status)
          ? result.status
          : undefined,
        groups: Array.isArray(result?.groups) ? result.groups.length : undefined,
        elapsedMs: Math.round(performance.now() - entry.start),
      })
      return { ...result, traceId: entry.id }
    }
    return result
  } catch (e) {
    if (entry) {
      const reason = !response
        ? '未收到业务服务的响应'
        : response.ok
          ? '业务服务的响应无法解析'
          : '分析请求失败（HTTP ' + response.status + '）'
      const receipt = decodeReceipt(response?.headers.get('x-ra-trace') ?? null)
      const explanation = modelFailure(receipt, code)
      entry.failure = explanation ?? reason
      logAnalysis(entry.id, {
        phase: 'failure',
        status: response?.status,
        ...receipt,
        elapsedMs: Math.round(performance.now() - entry.start),
      })
      if (explanation) throw Error(explanation)
    }
    throw e
  }
}

export async function until<T>(
  fn: () => Promise<T | undefined> | T | undefined,
  ms = 7000,
  reason = '等待页面响应超时',
): Promise<T> {
  const deadline = Date.now() + ms
  do {
    const value = await fn()
    if (value !== undefined) return value
    await sleep(65)
  } while (Date.now() < deadline)
  throw Error(reason)
}
