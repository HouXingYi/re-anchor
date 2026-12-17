/**
 * @file 隐藏中继页（`relay.html`）运行脚本，充当 Electron 宿主预加载桥与 MV3 Service Worker 之间的受信任通道。
 *
 * 上下游位置：
 * - 上游：Electron 宿主在扩展私有页 `chrome-extension://<id>/relay.html` 上注入 `window.reAnchorRelay` 桥接对象；
 *   业务网页本身绝不挂载此桥，避免网页脚本直接发起采集或屏蔽控制。
 * - 下游：通过 `chrome.runtime.connect({ name: 'relay' })` 与后台 Service Worker（`background/worker.ts`）双向转发命令和事件。
 */
import type { Command, Outbound } from '../protocol/wire'

declare global {
  interface Window {
    /** Electron 仅向扩展受信任中继页暴露的双向通信桥。 */
    reAnchorRelay: {
      /** 订阅宿主下发的控制命令。 */
      listen(cb: (command: Command) => void): void
      /** 向宿主上报连接就绪、文档生命周期、页面事件或命令执行结果。 */
      report(message: Outbound): void
    }
  }
}

const bridge = window.reAnchorRelay
let port: chrome.runtime.Port | undefined

/**
 * 与后台 Service Worker 建立长连接端口；若 MV3 Service Worker 空闲休眠或重启导致断开，
 * 每 400ms 自动重连并在连通后上报 `ready`，触发后台重新播报所有已连接文档。
 */
function connect() {
  port = chrome.runtime.connect({ name: 'relay' })
  port.onMessage.addListener((message: Outbound) => {
    // 仅放行扩展协议白名单中的出站消息类型，过滤未知载荷
    if (['hello', 'gone', 'event', 'result'].includes(message.kind)) bridge.report(message)
  })
  port.onDisconnect.addListener(() => {
    port = undefined
    setTimeout(connect, 400)
  })
  bridge.report({ kind: 'ready' })
}

// 监听宿主发来的控制命令并透传给 Service Worker；断线期间立即返回明确错误码而非静默丢弃
bridge.listen((command) => {
  if (command.kind !== 'command') return
  if (port) port.postMessage(command)
  else bridge.report({ ...command, kind: 'result', ok: false, error: 'RELAY_DISCONNECTED' })
})

connect()
