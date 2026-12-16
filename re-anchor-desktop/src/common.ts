import type { TraceEntry } from '../../contracts/policy'
import { decodeTrace, traces } from './ai-traces'
import { modelFailure } from './model-failure'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
export const appId = 'io.reanchor.desktop'
export const root = join(__dirname, '..', '..')
export type Input = Record<string, any>
export type Space = 'browse' | 'policies' | 'healing' | 'testing'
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
  'environments',
  'studio',
  'policies',
  'rules',
  'targets',
  'reports',
  'cases',
  'captures',
  'analyze',
  'todos',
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
  trace?: TraceEntry,
): Promise<any> {
  const entry =
    path === '/analyze' ? (trace ?? traces.begin((body as Input)?.operation)) : undefined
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
      await traces.finish(entry, decodeTrace(response.headers.get('x-ra-trace')))
      return { ...result, traceId: entry.id }
    }
    return result
  } catch (e) {
    if (entry) {
      const reason = !response
        ? '未收到本机服务的响应'
        : response.ok
          ? '本机服务的响应无法解析'
          : '本机分析请求失败（HTTP ' + response.status + '）'
      const receipt = decodeTrace(response?.headers.get('x-ra-trace') ?? null)
      const explanation = modelFailure(receipt, code)
      await traces.finish(entry, receipt, explanation ?? reason)
      if (explanation) throw Error(explanation)
    }
    throw e
  }
}
async function send(path: string, method: string, body: unknown, requestId?: string) {
  const port = Number(process.env.RA_API_PORT || 18080)
  return fetch('http://127.0.0.1:' + port + '/api/v1' + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(path === '/analyze' ? 95000 : 15000),
    headers: {
      'X-ReAnchor-Client': 're-anchor-electron',
      'X-Request-Id': requestId ?? randomUUID(),
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw Error('无法连接本机业务服务，请检查端口 ' + port)
  })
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
