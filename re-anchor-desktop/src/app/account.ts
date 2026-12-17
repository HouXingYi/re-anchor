/**
 * @file 账号会话、业务服务寻址与跨账号隔离模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 解析并严格校验业务服务端点 `serverOrigin`（支持环境变量 `RA_API_URL`、便携版同目录 `server.json` 或本机默认端口）。
 * 2. 管理当前登录态（登录、登出、启动时从系统密钥链加密文件恢复会话）及跨账号存储作用域 `accountScope`。
 * 3. 利用 `AsyncLocalStorage` 将所有异步业务请求绑定到发起时的登录上下文，防止切换账号或登录过期后迟到的回调错误复用新账号凭据。
 * 4. 封装底层 `send()`，统一注入客户端标识头、请求 ID、幂等键与 Bearer Token，并在收到 `401` 时触发会话清理与过期回调。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（令牌始终留在主进程内存与 OS 加密存储中，绝不下发给工作台渲染进程）。
 * - 上游调用方：`app/studio.ts`（处理 `account.*` 指令并用 `asUser()` 包裹工作台请求）、`shared/common.ts`（调用 `send()`）、
 *   `browser/profile.ts` 与 `browser/recent-pages.ts`（读取 `storageScope()` / `encryptedStorage()`）、`app/development.ts`、`testing/integration.ts`。
 * - 下游依赖：Electron `app` / `safeStorage`、Node.js `AsyncLocalStorage` / `crypto` / `fs`、业务服务 `/api/v1/*`。
 */
import { app, safeStorage } from 'electron'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 业务服务返回的当前登录用户基本信息（不含敏感令牌）。 */
type User = { id: string; name: string }

/** 主进程内部持有的完整登录会话对象，包含鉴权令牌与本地存储隔离前缀。 */
type Login = { user: User; token: string; scope: string }

/**
 * 校验并规范化业务服务源站地址（Origin）。
 * 仅允许远程 HTTPS 或本机回环（localhost / 127.0.0.1 / [::1]）HTTP，禁止内嵌凭据、子路径、查询串或哈希。
 * @param value 配置的服务地址字符串。
 * @returns 规范化后的 `origin`（例如 `http://127.0.0.1:18080`）。
 * @throws 地址不符合安全规则或无法解析时抛出错误。
 */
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

/**
 * 按优先级读取业务服务源站地址：
 * 1. `RA_API_URL` 环境变量；
 * 2. 打包便携版在未指定 `RA_API_PORT` 时，读取可执行文件同级 `server.json` 中的 `url`；
 * 3. 回退到本机 `127.0.0.1` + `RA_API_PORT`（默认 18080）。
 * @returns 校验后的业务服务 `origin`。
 */
function readOrigin() {
  if (process.env.RA_API_URL) return serverOrigin(process.env.RA_API_URL)
  if (!process.env.RA_API_PORT && app?.isPackaged) {
    const file = join(dirname(process.execPath), 'server.json')
    if (existsSync(file)) return serverOrigin(JSON.parse(readFileSync(file, 'utf8')).url)
  }
  return serverOrigin('http://127.0.0.1:' + Number(process.env.RA_API_PORT || 18080))
}

let origin: string | undefined
/** 惰性读取并缓存当前进程生命周期内的业务服务源站地址。 */
const configuredOrigin = () => (origin ??= readOrigin())

/** 计算字符串的 SHA-256 十六进制摘要，用于隔离目录名和会话文件名。 */
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * 计算账号在本地持久化存储（浏览器分区、最近浏览记录等）中的隔离前缀。
 * @param origin 业务服务源站地址。
 * @param key 账号唯一标识（用户 ID）。
 * @returns 隔离前缀字符串；仅对本机默认端口的迁移旧账号 `local` 返回空串以复用原有浏览器数据，其余返回 `origin/key` 的 SHA-256 哈希。
 */
export function accountScope(origin: string, key: string) {
  // 仅允许从早期本机单账号升级而来的 local 账号继续沿用原有浏览器会话分区。
  if (origin === 'http://127.0.0.1:18080' && key === 'local') return ''
  return digest(origin + '/' + key)
}

/**
 * 向业务服务发起底层 HTTP 请求，附加客户端版本头、链路追踪 ID、幂等键与可选鉴权头。
 * @param path 接口相对路径（自动拼接 `/api/v1` 前缀）。
 * @param method HTTP 方法。
 * @param body 可选请求体对象，序列化为 JSON 发送。
 * @param token 可选的 Bearer 令牌。
 * @param requestId 可选的外部追踪 ID（如 AI 分析 traceId），缺省时自动生成 UUID。
 * @returns 原生 `Response` 对象；禁止自动跟随重定向（`redirect: 'error'`）。
 * @throws 网络连接失败或超时时抛出可读连接错误。
 */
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
    // AI 分析耗时较长给 95s，登出快速超时 3s，普通业务接口 15s。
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

// 当前 Electron 进程内的所有原生浏览视图都归属于同一登录账号。
// 借助 AsyncLocalStorage 把整个异步链路绑定到发起时刻的 Login 对象，避免切号后迟到的回调冒用新账号发起请求。
const context = new AsyncLocalStorage<Login>()
let active: Login | undefined
let changing = false
let onExpired: (() => void) | undefined

/** 获取当前已登录账号的本地存储隔离前缀；未登录时返回空串。 */
export const storageScope = () => active?.scope ?? ''

/** 判断当前是否处于已登录且未正在切换账号的稳定状态。 */
export const signedIn = () => !!active && !changing

/**
 * 在当前登录账号的 `AsyncLocalStorage` 上下文中执行同步或异步回调。
 * @typeParam T 回调返回值类型。
 * @param fn 待执行的业务逻辑回调。
 * @returns 回调返回值。
 * @throws 当前未登录或正在切号时抛出 `请先登录`。
 */
export function asUser<T>(fn: () => T) {
  if (!active || changing) throw Error('请先登录')
  return context.run(active, fn)
}

/**
 * 在当前账号上下文保护下向业务服务发送请求，并在发出前后二次比对账号归属，统一处理 `401` 登录失效。
 * @param path 业务接口相对路径。
 * @param method HTTP 方法。
 * @param body 可选 JSON 请求体。
 * @param requestId 可选链路追踪 ID。
 * @returns 业务服务响应对象。
 * @throws 若请求期间账号已切换抛出 `账号已切换`；若服务端返回 401 则清理本地会话、通知工作台并抛出登录失效错误。
 */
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

/** 计算当前业务服务源站对应的本地加密会话令牌文件路径（按源站摘要分文件存储）。 */
function sessionPath() {
  return join(app.getPath('userData'), 'session-' + digest(configuredOrigin()) + '.bin')
}

/** 清除磁盘上的加密会话文件并置空内存中的当前登录态。 */
function forget() {
  rmSync(sessionPath(), { force: true })
  active = undefined
}

/**
 * 检测操作系统是否提供真正安全的异步加密存储（OS Keychain / DPAPI）。
 * 在 Linux 上显式排除降级的 `basic_text` 明文后端，防止令牌明文落盘。
 * @returns 可用时返回 `true`，否则返回 `false`。
 */
export async function encryptedStorage() {
  return (
    (await safeStorage.isAsyncEncryptionAvailable()) &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  )
}

/**
 * 校验登录或 `/me` 恢复接口的响应，建立内存登录态并按需加密持久化令牌。
 * @param response 业务服务响应对象。
 * @param existing 若为启动恢复流程则传入已有令牌（不再重复写盘）。
 * @returns 脱敏后的当前用户信息 `{ id, name }`。
 * @throws 响应非 2xx 或缺少必要字段时抛出错误。
 */
async function establish(response: Response, existing?: string) {
  const result = (await response.json()) as User & { token?: string; message?: string }
  if (!response.ok) throw Error(result.message || '登录失败，请检查服务')
  const { id, name } = result
  const token = existing || result.token
  if (!token || !id || !name) throw Error('登录信息不完整，请检查服务版本')
  const scope = accountScope(configuredOrigin(), id)
  if (!existing && (await encryptedStorage())) {
    writeFileSync(sessionPath(), await safeStorage.encryptStringAsync(token), { mode: 0o600 })
  }
  active = { user: { id, name }, token, scope }
  return active.user
}

/**
 * 处理工作台发来的账号生命周期指令（串行加锁防止并发登录/登出竞态）。
 * @param method 指令名：`account.login`、`account.logout` 或 `account.current`。
 * @param name 登录时输入的昵称。
 * @param expired 后续请求遇到 401 登录过期时触发的回调（由 `Studio` 传入，用于重置原生视图并通知 UI）。
 * @returns `account.login`/`account.current` 返回用户信息或 `null`；`account.logout` 返回 `undefined`。
 * @throws 正在切号、重复登录、指令非法或服务端拒绝时抛出错误。
 */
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
      // 密钥链不可用或会话密文损坏时，静默丢弃并回到未登录态。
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
