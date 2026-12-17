/**
 * @file 工作台主窗口预加载脚本（Preload 沙箱边界）。
 *
 * 【本文件职责】
 * 在开启 `sandbox: true` 与 `contextIsolation: true` 的前提下，通过 `contextBridge` 向工作台 React
 * 渲染进程仅暴露两个受控 API：`window.reAnchor.request`（请求-响应）和 `window.reAnchor.subscribe`（事件订阅），
 * 严禁把原始 `ipcRenderer` 或 Node.js 能力泄露到页面主世界。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：工作台 `BrowserWindow` 的预加载隔离上下文（Preload Context）。
 * - 上游加载方：`app/studio.ts` 创建主窗口时通过 `webPreferences.preload` 注入。
 * - 下游交互方：渲染进程 `re-anchor-web` 通过 `window.reAnchor` 调用；主进程 `app/studio.ts` 监听 `studio:request` 并推送 `studio:event`。
 */
import { contextBridge, ipcRenderer } from 'electron'

// 通过 contextBridge 将最小化 IPC 门面冻结挂载到渲染进程的 window.reAnchor 上。
contextBridge.exposeInMainWorld('reAnchor', {
  /**
   * 向主进程发起工作台业务指令调用。
   * @param method 指令名称（如 `api`、`account.login`、`view.navigate`、`capture.assist` 等）。
   * @param payload 指令参数对象，默认空对象。
   * @returns 主进程 `Studio.dispatch` 的异步返回结果。
   */
  request: (method: string, payload: unknown = {}) =>
    ipcRenderer.invoke('studio:request', method, payload),

  /**
   * 订阅主进程主动推送的工作台状态与页面采集事件。
   * @param fn 接收到 `{ type, payload }` 事件对象时的回调。
   * @returns 取消订阅的清理函数，供 React effect 卸载时释放监听器，防止内存泄漏。
   */
  subscribe: (fn: (event: unknown) => void) => {
    const listener = (_: Electron.IpcRendererEvent, event: unknown) => fn(event)
    ipcRenderer.on('studio:event', listener)
    return () => ipcRenderer.removeListener('studio:event', listener)
  },
})
