import { app, safeStorage } from 'electron'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { traces } from './ai-traces'

type User = { id: string; name: string }
type Login = { user: User; token: string; scope: string }

export function serverOrigin(value: string) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    !(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('业务服务地址应为 HTTPS 站点地址，本机开发可使用 HTTP。')
  return url.origin
}

function readOrigin() {
  if (process.env.RA_API_URL) return serverOrigin(process.env.RA_API_URL)
  if (!process.env.RA_API_PORT && app?.isPackaged) {
    const file = join(dirname(process.execPath), 'server.json')
    if (existsSync(file)) return serverOrigin(JSON.parse(readFileSync(file, 'utf8')).url)
  }
  return serverOrigin('http://127.0.0.1:' + Number(process.env.RA_API_PORT || 18080))
}
let origin: string | undefined
const configuredOrigin = () => (origin ??= readOrigin())

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export function accountScope(origin: string, key: string) {
  // Keep the original browser sessions and AI history for the migrated local owner only.
  if (origin === 'http://127.0.0.1:18080' && key === 'local') return ''
  return digest(origin + '/' + key)
}

async function request(
  path: string,
  method: string,
  body: unknown,
  token?: string,
  requestId?: string,
) {
  const origin = configuredOrigin()
  return fetch(origin + '/api/v1' + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(path === '/analyze' ? 95000 : path === '/logout' ? 3000 : 15000),
    headers: {
      'X-ReAnchor-Client': 're-anchor-electron',
      'X-Request-Id': requestId ?? randomUUID(),
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw Error('无法连接业务服务，请检查 ' + origin)
  })
}

// All native views in this process belong to one account. Bind asynchronous work to
// that login so a late callback cannot send a request as the next person.
const context = new AsyncLocalStorage<Login>()
let active: Login | undefined
let changing = false
let onExpired: (() => void) | undefined
export const storageScope = () => active?.scope ?? ''
export const signedIn = () => !!active && !changing
export function asUser<T>(fn: () => T) {
  if (!active || changing) throw Error('请先登录')
  return context.run(active, fn)
}

export async function send(path: string, method: string, body: unknown, requestId?: string) {
  const owner = context.getStore() ?? active
  if (owner !== active) throw Error('账号已切换')
  const response = await request(path, method, body, owner?.token, requestId)
  if (owner !== active) throw Error('账号已切换')
  if (owner && response.status === 401) {
    forget()
    onExpired?.()
    throw Error('登录已失效，请重新登录')
  }
  return response
}

function sessionPath() {
  return join(app.getPath('userData'), 'session-' + digest(configuredOrigin()) + '.bin')
}

function forget() {
  rmSync(sessionPath(), { force: true })
  active = undefined
  traces.reset()
}

export async function encryptedStorage() {
  return (
    (await safeStorage.isAsyncEncryptionAvailable()) &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  )
}

async function establish(response: Response, existing?: string) {
  const result = (await response.json()) as User & { token?: string; message?: string }
  if (!response.ok) throw Error(result.message || '登录失败，请检查服务')
  const { id, name } = result
  const token = existing || result.token
  if (!token || !id || !name) throw Error('登录信息不完整，请检查服务版本')
  const scope = accountScope(configuredOrigin(), id)
  const dir = join(app.getPath('userData'), scope)
  await mkdir(dir, { recursive: true })
  await traces.open(dir)
  if (!existing && (await encryptedStorage())) {
    writeFileSync(sessionPath(), await safeStorage.encryptStringAsync(token), { mode: 0o600 })
  }
  active = { user: { id, name }, token, scope }
  return active.user
}

export async function account(method: string, name: string | undefined, expired: () => void) {
  if (changing) throw Error('正在切换账号，请稍后重试')
  changing = true
  onExpired = expired
  try {
    if (method === 'account.logout') {
      const previous = active
      forget()
      if (previous) await request('/logout', 'POST', {}, previous.token).catch(() => {})
      return
    }
    if (method === 'account.login') {
      if (active) throw Error('请先退出当前账号')
      return await establish(await request('/login', 'POST', { name }))
    }
    if (method !== 'account.current') throw Error('未开放此操作')
    if (active) return active.user
    if (!existsSync(sessionPath()) || !(await encryptedStorage())) return null
    let token: string
    try {
      token = (await safeStorage.decryptStringAsync(readFileSync(sessionPath()))).result
    } catch {
      forget()
      return null
    }
    const response = await request('/me', 'GET', undefined, token)
    if (response.status === 401) {
      forget()
      return null
    }
    return await establish(response, token)
  } finally {
    changing = false
  }
}
