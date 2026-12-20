/**
 * 本文件职责：封装渲染进程与 Electron 桌面宿主之间的 IPC 桥接通信、API 转发、视图控制及错误文案清洗。
 * 在界面/业务链路中的位置：位于 src/lib/ 底层通信层，是所有业务服务与 React Hook 调用桌面宿主与后端接口的唯一出口。
 */

import type { Workspace } from './contracts'

/** 桌面宿主向渲染进程主动推送的事件结构。 */
export type WireEvent = { type: string; payload: unknown }

/** Electron preload 注入到 window.reAnchor 的桌面通信桥接接口。 */
export interface StudioBridge {
  request(method: string, payload?: unknown): Promise<unknown>
  subscribe(listener: (event: WireEvent) => void): () => void
}
declare global {
  interface Window {
    reAnchor?: StudioBridge
  }
}

/** 当前是否处于未挂载桌面桥接的独立浏览器预览环境。 */
export const standalone = !globalThis.window?.reAnchor
let bridge = globalThis.window?.reAnchor

/**
 * 校验桌面桥接是否就绪；若用户直接在普通浏览器打开页面则给出明确错误提示。
 */
export async function connect() {
  if (!bridge) throw Error('未连接桌面工作台，请从 Re:Anchor 客户端启动。')
}

/**
 * 向桌面主进程发起一次 RPC 请求并返回泛型结果。
 *
 * @param method 宿主注册的方法名（如 view.navigate、matcher.preview）
 * @param payload 请求载荷，默认为空对象
 */
export const invoke = async <T = void>(method: string, payload: unknown = {}) =>
  (await bridge!.request(method, payload)) as T

/**
 * 订阅桌面主进程推送的实时事件（如页面导航变化、点选回调、策略命中状态）。
 *
 * @param listener 事件监听函数
 * @returns 用于取消订阅的清理函数
 */
export const subscribe = (listener: (event: WireEvent) => void) => bridge!.subscribe(listener)

/**
 * 通过桌面宿主代理调用后端 REST API，由宿主统一附带会话鉴权并隔离凭据。
 *
 * @param path 接口路径（相对 /api/v1）
 * @param method HTTP 方法，默认 GET
 * @param body 可选请求体，undefined 时不透传该字段
 */
export const api = <T = void>(
  path: string,
  method = 'GET',
  body?: unknown,
  tabId?: string,
  activation?: number,
) =>
  invoke<T>('api', {
    path,
    method,
    ...(body === undefined ? {} : { body }),
    ...(tabId !== undefined && { tabId, ...(activation !== undefined && { activation }) }),
  })

/**
 * 将原生内置浏览器视图（WebContentsView）尺寸归零并隐藏。
 * 因原生视图绘制在渲染进程 DOM 之上，弹出模态框或离开浏览页前必须调用此方法。
 */
export const hideView = () =>
  invoke('view.bounds', { x: 0, y: 0, width: 0, height: 0, visible: false })

/**
 * 通知桌面主进程切换当前工作区（浏览与采集 / 访问策略）。
 *
 * @param workspace 目标工作区标识
 */
export const setWorkspace = (workspace: Workspace) => invoke('workspace.set', { workspace })

/**
 * 将异常对象规范化为面向用户展示的精简中文/文本错误提示。
 * 会剥离 Electron IPC 自动附加的 "Error invoking remote method '...'" 前缀，并截断至 400 字符以内。
 *
 * @param error 捕获到的未知错误
 */
export function fault(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .slice(0, 400)
}

/**
 * 关闭并清理当前网页上的预览屏蔽效果与高亮标记。
 * 使用 allSettled 确保即使其中一项失败也会尽量完成另一项清理。
 */
export async function stopPreview(tabId?: string, activation?: number) {
  const scope =
    tabId === undefined ? {} : { tabId, ...(activation !== undefined && { activation }) }
  await Promise.allSettled([
    invoke('matcher.block', { enabled: false, ...scope }),
    tabId === undefined ? invoke('matcher.clear') : invoke('matcher.clear', scope),
  ])
}
