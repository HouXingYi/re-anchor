import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
export const root = join(__dirname, '..', '..')
export type Input = Record<string, any>
export type Space = 'browse' | 'replay' | 'testing'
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
  'environments',
  'tasks',
  'grants',
  'runs',
  'cases',
  'case-runs',
  'suites',
  'drafts',
  'schedules',
  'pending-runs',
  'repairs',
  'ai-jobs',
  'settings',
  'health',
  'capabilities',
])
const readOnlyResources = new Set(['runs', 'pending-runs', 'control'])

export function exposedPath(path: string, method: string) {
  if (
    typeof path !== 'string' ||
    !apiMethods.has(method) ||
    !/^\/[\w-]+(\/[\w-]+)*(\?[\w%=&+.,:-]+)?$/.test(path)
  )
    throw Error('未开放此操作')
  const [, resource, action] = path.split('?')[0].split('/')
  const recovery = resource === 'control' && action === 'recovery'
  if (!allowedResources.has(resource) && !recovery) throw Error('未开放此操作')

  // Only the main process may claim execution rights and report action receipts.
  if (method !== 'GET' && (readOnlyResources.has(resource) || path.includes('/validations')))
    throw Error('未开放此操作')
  return path
}
export async function api(path: string, method = 'GET', body?: unknown): Promise<any> {
  const port = Number(process.env.RA_API_PORT || 18080)
  const response = await fetch('http://127.0.0.1:' + port + '/api/v1' + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      'X-ReAnchor-Client': 're-anchor-electron',
      'X-Request-Id': randomUUID(),
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw Error('无法连接本机业务服务，请检查端口 ' + port)
  })
  const data = await response.text()
  const result = data ? JSON.parse(data) : null
  if (!response.ok)
    throw Error(result?.message || result?.code || '服务请求失败 ' + response.status)
  return result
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
