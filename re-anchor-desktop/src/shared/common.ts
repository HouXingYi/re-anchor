/**
 * @file 桌面端通用基础模块（Electron 主进程）。
 *
 * 【本文件职责】
 * 1. 定义桌面宿主应用标识 `appId`、仓库/打包应用根目录 `root` 及跨模块复用的基础类型与异步等待工具。
 * 2. 提供参数安全校验函数：`id`（资源标识格式校验）、`address`（HTTP/HTTPS 网页地址校验）、`exposedPath`（渲染进程可调用的业务 API 白名单校验）。
 * 3. 封装统一的业务服务 HTTP 请求入口 `api()`，并对 `/analyze`（AI 分析请求）自动接入诊断追踪与失败回执解析。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：Electron 主进程（Node.js 环境）。
 * - 上游调用方：`main.ts`、`app/studio.ts`、`app/development.ts`、`browser/window-pages.ts`、`browser/browser.ts`、`browser/profile.ts`、`browser/navigation.ts`、`browser/recent-pages.ts`、`ai/configure.ts`、`system/taskbar.ts`、`testing/*`。
 * - 下游依赖：`app/account.ts`（带账号隔离上下文与鉴权头的 `send` 请求）、`ai/analysis-diagnostics.ts`（追踪 ID 与回执解码）、`ai/model-failure.ts`（模型失败文案翻译）。
 */
import {
  beginAnalysis,
  decodeReceipt,
  logAnalysis,
  type AnalysisCall,
} from '../ai/analysis-diagnostics'
import { modelFailure } from '../ai/model-failure'
import { send } from '../app/account'
import { join } from 'node:path'

/** Windows AppUserModelID，用于任务栏图标分组与系统通知归属。 */
export const appId = 'io.reanchor.desktop'

/**
 * 仓库根目录（开发态）或打包后 `resources/app` 根目录（便携版）。
 * 编译产物位于 `re-anchor-desktop/dist/shared/common.js`，向上回退三级即可精确到达根目录。
 */
export const root = join(__dirname, '..', '..', '..')

/** 跨模块与 IPC 透传的通用键值载荷对象。 */
export type Input = Record<string, any>

/** 工作台主导航空间：`'browse'`（浏览与采集）或 `'policies'`（访问策略管理）。 */
export type Space = 'browse' | 'policies'

/** 主进程向工作台渲染进程推送单向事件的回调函数签名。 */
export type Emit = (type: string, payload: unknown) => void

/**
 * 异步延时工具。
 * @param ms 等待的毫秒数。
 * @returns 延时结束后兑现的 Promise。
 */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 校验并透传外部传入的实体标识，防止路径穿越或非法字符注入。
 * @param value 待校验的标识值（仅允许 1~80 位字母、数字、下划线或连字符）。
 * @returns 校验通过的标识字符串。
 * @throws 当类型非字符串或格式不匹配时抛出错误。
 */
export function id(value: unknown) {
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) throw Error('标识无效')
  return value
}

/**
 * 校验并规范化外部网页地址，拦截非 HTTP(S) 协议、内嵌凭据以及超长 URL。
 * @param value 原始 URL 字符串。
 * @returns 经过 `URL` 解析规范化后的标准 `href`。
 * @throws 当 URL 无法解析、协议非 http/https、含用户名密码或长度超过 8192 时抛出错误。
 */
export function address(value: string) {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 8192)
    throw Error('请输入不含账号密码的 HTTP 或 HTTPS 地址')
  return url.href
}

/** 允许工作台渲染进程通过通用 `api` IPC 通道调用的 HTTP 方法白名单。 */
const apiMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * 允许工作台渲染进程通过通用 `api` IPC 通道访问的一级业务资源白名单。
 * 登录凭据接口（如 `/login`、`/logout`、`/me`）与内部测试接口均不在此列，必须由主进程专用通道托管。
 */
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

/**
 * 校验渲染进程请求转发的业务 API 路径与 HTTP 方法是否处于白名单内。
 * @param path 以 `/` 开头的相对接口路径（可含有限字符集的查询串）。
 * @param method HTTP 请求方法。
 * @returns 校验通过的原始路径。
 * @throws 当路径格式非法、方法不被允许或一级资源不在白名单中时抛出错误。
 */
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

/**
 * 通过账号会话模块向业务后端发起 JSON 请求，并对 `/analyze` 接入诊断追踪与失败归因。
 * @param path 业务接口相对路径（不含 `/api/v1` 前缀）。
 * @param method HTTP 方法，默认 `'GET'`。
 * @param body 可选的 JSON 请求体。
 * @param call 可选的分析调用追踪上下文（通常仅在 `/analyze` 链路中由上层透传，以便复用同一 traceId）。
 * @returns 解析后的 JSON 响应对象；对 `/analyze` 会额外附加 `traceId` 字段。
 * @throws 网络异常、非 2xx 响应或解析失败时抛出面向用户的错误；对 `/analyze` 会优先返回基于 `X-RA-Trace` 回执解释后的失败原因。
 */
export async function api(
  path: string,
  method = 'GET',
  body?: unknown,
  call?: AnalysisCall,
): Promise<any> {
  // 仅对 AI 分析接口启用链路追踪，避免普通业务 CRUD 产生多余诊断日志。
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
      // 诊断日志仅记录状态与数量级等脱敏元数据，不落盘任何网页或模型内容。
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
      // 尝试从 X-RA-Trace 响应头解码模型供应商回执，将底层 503 翻译为可读故障提示。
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

/**
 * 以固定间隔（65ms）轮询条件函数，直到返回非 `undefined` 的结果或超过截止时间。
 * @typeParam T 期望等待的目标结果类型。
 * @param fn 每次轮询执行的探测回调，返回 `undefined` 表示尚未就绪。
 * @param ms 最长等待时长（毫秒），默认 7000ms。
 * @param reason 超时后抛出错误的提示文案。
 * @returns 首个非 `undefined` 的探测返回值。
 * @throws 超时仍未得到非 `undefined` 结果时抛出 Error。
 */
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
