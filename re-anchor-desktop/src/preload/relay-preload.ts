/**
 * @file 内置扩展中继页预加载脚本（Preload 沙箱边界）。
 *
 * 【本文件职责】
 * 为隐藏的扩展中继窗口（`chrome-extension://<extId>/relay.html`）搭建与 Electron 主进程之间的双向 IPC 桥梁：
 * 通过 `contextBridge` 仅暴露 `window.reAnchorRelay.report`（中继页上报文档握手/事件/命令回执）和
 * `window.reAnchorRelay.listen`（监听主进程下发的扩展控制指令）。
 *
 * 【在 Electron 进程边界与主链路中的上下游位置】
 * - 运行进程：隐藏中继 `BrowserWindow` 的预加载隔离上下文（与目标网页共享隔离 `Session`）。
 * - 上游加载方：`browser/profile.ts` 在 `BrowserProfile.open()` 中创建隐藏中继窗口时通过 `webPreferences.preload` 注入。
 * - 下游交互方：内置扩展 `re-anchor-extension` 的 `relay.html` 脚本通过 `window.reAnchorRelay` 与主进程 `browser/profile.ts` 通信（`relay:report` / `relay:command`）。
 */
import { contextBridge, ipcRenderer } from 'electron'

// 仅暴露两个极简通信通道，避免扩展页面获得额外 Electron/Node 权限。
contextBridge.exposeInMainWorld('reAnchorRelay', {
  /**
   * 将扩展侧产生的就绪信号、文档握手（hello/gone）、页面事件或命令执行结果上报至主进程。
   * @param data 符合 `contracts/relay` `Outbound` 契约的消息对象。
   */
  report: (data: unknown) => ipcRenderer.send('relay:report', data),

  /**
   * 注册监听主进程下发的扩展控制指令（`relay:command`）。
   * @param cb 收到指令载荷后由扩展中继页转发至对应 tab/frame 内容脚本的回调函数。
   */
  listen: (cb: (data: unknown) => void) =>
    ipcRenderer.on('relay:command', (_, command) => cb(command)),
})
