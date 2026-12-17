/**
 * @file 内容脚本通信通道与跨源父子 iframe 拓扑发现模块。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts` 在文档启动时初始化。
 * - 下游：通过 `chrome.runtime.connect({ name: 'document' })` 连接 `background/worker.ts` 收发控制命令与事件，
 *   并借助 `window.postMessage` 仅交换子 iframe 的 `documentEpoch` 与路径提示，结合 `locator/anchors.ts`
 *   构建父子 frame 根链与实时视口偏移。
 */
import { visible, type DomRoot, type RootHop } from '@re-anchor/matcher'
import { anchor, shadowPath } from '../locator/anchors'
import type { Command, Scope } from '../protocol/wire'

/**
 * 在当前文档及其所有嵌套 Open Shadow DOM 中，通过 `contentWindow === source` 精确反查发起 `postMessage` 的子 `<iframe>`。
 *
 * @param source `MessageEvent.source` 发送方窗口引用
 * @param root 当前搜索的 DOM 根（文档或开放 ShadowRoot）
 * @returns 匹配的 `HTMLIFrameElement`；找不到则返回 `undefined`
 */
// 只通过 postMessage 发现框架关系，命令和页面证据都通过独立扩展端口传输。
function frameFor(source: MessageEventSource, root: DomRoot): HTMLIFrameElement | undefined {
  for (const frame of root.querySelectorAll('iframe'))
    if (frame.contentWindow === source) return frame
  for (const el of root.querySelectorAll('*'))
    if (el.shadowRoot) {
      const found = frameFor(source, el.shadowRoot)
      if (found) return found
    }
}

/**
 * 建立当前文档到后台 Service Worker 的双向端口，维护作用域绑定、子 iframe 偏移追踪与断线自动重连。
 *
 * @param documentEpoch 当前文档唯一纪元
 * @param run 收到后台控制命令时的执行回调
 * @param revoke 中继断开或端口断开时清理临时状态的回调
 * @param blocked 判断某子 `<iframe>` 元素在父文档中是否被屏蔽的谓词
 * @param frameCover 收到父文档遮挡状态变化（`cover`）时更新子文档整帧阻断状态的回调
 * @returns 事件上报函数、当前绑定的顶层作用域读取器、子帧状态刷新器与实时子帧边界查询函数
 */
export function documentChannel(
  documentEpoch: string,
  run: (command: Command) => unknown,
  revoke: () => void,
  blocked: (element: Element) => boolean,
  frameCover: (covered: boolean) => void,
) {
  let port: chrome.runtime.Port | undefined
  let scope: Scope | undefined

  /** 安全向 Service Worker 发送消息，吞掉端口瞬断异常（由 `onDisconnect` 负责重连）。 */
  function send(message: object) {
    try {
      port?.postMessage(message)
    } catch {
      /* 断线后由 onDisconnect 重新连接。 */
    }
  }

  /** 向后台上报页面事件（如 `capture.picked`、`matcher.stale`、`policy.status`）。 */
  function report(type: string, payload: unknown) {
    send({ kind: 'event', type, payload })
  }

  /** 已完成拓扑握手的子 `<iframe>` 元素到其 `childEpoch` 的映射表。 */
  const children = new Map<HTMLIFrameElement, string>()

  /**
   * 显式读取当前所有可见、未被屏蔽且未处于 `inert` 状态的直接子 iframe 内容区左上角坐标。
   * 页面布局在截图或发现前可能已发生变化但未触发滚动，因此 `capture.discover` 每次显式调用本函数刷新偏移。
   *
   * @returns 可见子文档的纪元与内容区原点偏移列表（已加上 `clientLeft`/`clientTop` 扣除边框厚度）
   */
  function frameViews() {
    return [...children].flatMap(([frame, epoch]) => {
      if (!visible(frame) || blocked(frame) || frame.closest('[inert]')) return []
      const rect = frame.getBoundingClientRect()
      return [{ epoch, x: rect.left + frame.clientLeft, y: rect.top + frame.clientTop }]
    })
  }

  let frameRequest = 0

  /**
   * 合并到下一动画帧（`requestAnimationFrame`）同步全部已连接子 iframe 的最新偏移和父级遮挡状态，
   * 避免高频滚动或样式抖动导致后台消息风暴。
   */
  function refreshFrames() {
    if (!children.size || frameRequest) return
    frameRequest = requestAnimationFrame(() => {
      frameRequest = 0
      for (const [frame, childEpoch] of children) {
        if (!frame.isConnected) {
          children.delete(frame)
          continue
        }
        const box = frame.getBoundingClientRect()
        send({
          kind: 'frame-state',
          childEpoch,
          // 使用 box.left + clientLeft 换算到子 iframe 视口 (0, 0) 的精确位置（扣除 iframe 边框宽度）
          x: box.left + frame.clientLeft,
          y: box.top + frame.clientTop,
          covered: blocked(frame),
        })
      }
    })
  }
  addEventListener('resize', refreshFrames, true)
  addEventListener('scroll', refreshFrames, true)

  // 监听子 iframe 发来的拓扑握手信号，仅接收合法 http/https 来源，再经独立扩展端口上报给后台
  addEventListener(
    'message',
    (event) => {
      if (
        !event.source ||
        event.data?.channel !== 're-anchor:link' ||
        typeof event.data.childEpoch !== 'string' ||
        !event.origin.match(/^https?:\/\//)
      )
        return
      const frame = frameFor(event.source, document)
      if (!frame) return
      try {
        // 先记录 iframe 外层可能存在的 Open Shadow 链，再追加当前 frame 跳点
        const roots: RootHop[] = [
          ...shadowPath(frame),
          {
            kind: 'frame',
            host: { css: anchor(frame) },
            origin: event.origin,
            pathHint: String(event.data.path || '/'),
          },
        ]
        children.set(frame, event.data.childEpoch)
        const box = frame.getBoundingClientRect()
        send({
          kind: 'link',
          childEpoch: event.data.childEpoch,
          origin: event.origin,
          roots,
          x: box.left + frame.clientLeft,
          y: box.top + frame.clientTop,
        })
        refreshFrames()
      } catch {
        /* 无法生成唯一稳定锚点的歧义 iframe 宿主保持不可用状态，不做猜测。 */
      }
    },
    true,
  )

  /**
   * 连接（或重连）后台 Service Worker：
   * 1. 发送 `hello` 声明 `documentEpoch`；
   * 2. 若当前文档位于子 frame，每 500ms 向父窗口广播一次 `re-anchor:link`，直到收到后台下发的 `bind` 后停止重试。
   */
  function connect() {
    const channel = chrome.runtime.connect({ name: 'document' })
    port = channel
    scope = undefined
    let retry: ReturnType<typeof setInterval> | undefined
    channel.onMessage.addListener(
      (
        message:
          | Command
          | { kind: 'bind'; scope: Scope }
          | { kind: 'revoke' }
          | { kind: 'cover'; covered: boolean },
      ) => {
        if (message.kind === 'revoke') return revoke()
        if (message.kind === 'cover') return frameCover(message.covered)
        if (message.kind === 'bind') {
          scope = message.scope
          clearInterval(retry)
          return
        }
        if (message.kind !== 'command') return
        try {
          const value = run(message)
          if (message.requestId)
            send({ kind: 'result', requestId: message.requestId, ok: true, value })
        } catch (error) {
          if (message.requestId)
            send({
              kind: 'result',
              requestId: message.requestId,
              ok: false,
              error: error instanceof Error ? error.message : 'COMMAND_FAILED',
            })
        }
      },
    )
    channel.onDisconnect.addListener(() => {
      revoke()
      clearInterval(retry)
      scope = undefined
      port = undefined
      // 仅在扩展自身上下文仍有效（未卸载/刷新）时在 300ms 后重连，应对 Service Worker 休眠重启
      if (chrome.runtime?.id) setTimeout(connect, 300)
    })
    send({ kind: 'hello', documentEpoch })
    if (window !== parent) {
      const link = () =>
        parent.postMessage(
          { channel: 're-anchor:link', childEpoch: documentEpoch, path: location.pathname },
          '*',
        )
      link()
      retry = setInterval(link, 500)
    }
  }
  connect()
  return { report, scope: () => scope, refreshFrames, frameViews }
}
