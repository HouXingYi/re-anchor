/**
 * @file Chrome MV3 后台 Service Worker 主入口，负责端口鉴权、文档生命周期管理、命令路由、跨 frame 策略分发与状态汇总。
 *
 * 上下游位置：
 * - 上游：接收来自受信任中继页（`relay/relay.ts`）的控制命令，以及来自所有 HTTP/HTTPS 文档（`content/channel.ts`）的长连接端口。
 * - 下游：依赖 `background/routes.ts` 解析跨 frame 根链，依赖 `background/batch.ts` 编排跨文档聚合请求，
 *   并将单文档命令、作用域绑定（`bind`）、遮挡通知（`cover`）和长期策略（`policy.apply`）派发到各内容脚本。
 */
import {
  address,
  findFrame,
  linkChild,
  peers,
  routeKey,
  scopeFor,
  scopeOf,
  type Peer,
} from './routes'
import {
  controlMethods,
  randomId,
  type Command,
  type Guard,
  type Link,
  type Payload,
} from '../protocol/wire'
import { batchMethods, dispatchBatch } from './batch'

/** 追踪一条已发往目标内容脚本、尚未收到响应的在途请求。 */
interface PendingRequest {
  /** 发起路由的来源文档（通常是顶层文档），回传结果时复用其地址头。 */
  from: Peer
  /** 实际接收该命令的目标文档（可能是嵌套子 frame）。 */
  to: Peer
  /** 命令方法名，用于识别 `capture.snapshot` 等需要跨 frame 坐标换算的结果。 */
  method: string
  /** 批量子请求的内部回调；普通单发请求留空，结果直接经中继回传宿主。 */
  complete?: (message: DocumentResult) => void
}

/** 内容脚本执行命令后回传给 Service Worker 的结果消息结构。 */
interface DocumentResult {
  kind: 'result'
  requestId: string
  ok: boolean
  error?: string
  value?: {
    rect?: { x: number; y: number }
    url?: string
  }
}

/** 在途单文档请求表，键为 `requestId`。 */
const pendingRequests = new Map<string, PendingRequest>()

/** 在途批量聚合请求集合，用于防重放（`DUPLICATE_REQUEST`）。 */
const pendingBatches = new Set<string>()

/** 每个标签页当前生效的长期屏蔽策略缓存，键为 `tabId`，用于子 frame 重建或链接就绪后自动补发。 */
const activeTargets = new Map<number, Guard[]>()

/** 当前唯一活跃的受信任中继页端口。 */
let relay: chrome.runtime.Port | undefined

/** 获取指定标签页的顶层文档节点（`frame === 0`）。 */
const tabRoot = (tab: number) => peers.get(routeKey({ tab, frame: 0 }))

/**
 * 安全向中继页发送消息；中继页短暂断连时静默吞掉异常，待重连后由 `connectRelay` 全量重播 `hello`。
 *
 * @param message 待转发给宿主的出站协议消息
 */
function send(message: object) {
  try {
    relay?.postMessage(message)
  } catch {
    /* 新中继会重新收到全部已连接文档。 */
  }
}

/**
 * 若文档父链完整，向内容脚本下发其最新顶层作用域（`Scope`），供后续点选生成完整跨 frame 指纹。
 *
 * @param peer 目标文档节点
 */
function bind(peer: Peer) {
  const scope = scopeOf(peer)
  if (scope) peer.port.postMessage({ kind: 'bind', scope })
}

/**
 * 向宿主宣告某文档上线（`hello`），同时下发该文档的当前绑定作用域。
 *
 * @param peer 新注册或需重播的文档节点
 */
function announce(peer: Peer) {
  send({ kind: 'hello', ...address(peer), url: peer.url.href })
  bind(peer)
}

/**
 * 合并同一标签页内所有有效文档当前实际生效的长期策略 ID，统一以顶层文档地址上报 `policy.status`。
 * 临时预览规则不计入长期策略状态。
 *
 * @param tab 目标标签页 ID
 */
function publishStatus(tab: number) {
  const top = tabRoot(tab)
  if (!top) return
  const ids = new Set<string>()
  for (const peer of peers.values()) {
    if (peer.tab === tab && scopeOf(peer)) for (const id of peer.hits ?? []) ids.add(id)
  }
  send({ kind: 'event', type: 'policy.status', payload: { ids: [...ids] }, ...address(top) })
}

/**
 * 清理已断开或被新文档替换的端口，立即使所有关联该文档的在途请求以 `DOCUMENT_GONE` 失败，
 * 并清理策略缓存或刷新合并状态后向宿主发送 `gone`。
 *
 * @param peer 已失效的文档节点
 */
function disconnect(peer: Peer) {
  if (peers.get(routeKey(peer)) !== peer) return
  peers.delete(routeKey(peer))
  for (const [id, entry] of pendingRequests) {
    if (entry.from !== peer && entry.to !== peer) continue
    pendingRequests.delete(id)
    const failure: DocumentResult = {
      kind: 'result',
      ...address(entry.from),
      requestId: id,
      ok: false,
      error: 'DOCUMENT_GONE',
    }
    if (entry.complete) entry.complete(failure)
    else send(failure)
  }
  if (!peer.frame) activeTargets.delete(peer.tab)
  else if (peer.hits?.length) publishStatus(peer.tab)
  send({ kind: 'gone', ...address(peer) })
}

/**
 * 将标签页内由宿主筛选后的长期屏蔽策略按根链拆分并分发到各自归属的文档。
 * 完整 URL 仅在宿主中匹配一次；此处把规则顶层 origin/pathPrefix 归一到当前顶层页面，
 * 再借助 `findFrame` 精准路由到每个已关联的子 frame。
 *
 * @param tab 目标标签页 ID
 */
function distribute(tab: number) {
  const top = tabRoot(tab)
  const active = activeTargets.get(tab)
  if (!top || !active) return
  const groups = new Map<Peer, Guard[]>()
  for (const peer of peers.values()) {
    if (peer.tab !== tab || !scopeOf(peer)) continue
    // 顶层 SPA 切换地址不会重新连接子文档，下次点选前同步其顶层上下文。
    if (peer.frame) bind(peer)
    groups.set(peer, [])
  }
  for (const target of active) {
    if (!target.fingerprint?.scope) continue
    const copy = structuredClone(target)
    const scope = copy.fingerprint.scope
    // 宿主已完成完整 URL 规则筛选，这里将顶层路径放宽为 '/' 以兼容同源 SPA 路由切换后的规则复用
    scope.origin = top.url.origin
    scope.pathPrefix = '/'
    const destination = findFrame(top, scope)
    if (destination) groups.get(destination)?.push(copy)
  }
  for (const [peer, targets] of groups) {
    peer.port.postMessage({
      kind: 'command',
      method: 'policy.apply',
      requestId: '',
      ...address(peer),
      payload: { targets },
    })
  }
}

/**
 * 执行批量聚合命令：为 `dispatchBatch` 提供带 5.5 秒超时保护的内部子请求通道，
 * 并在全部子请求结束后校验中继端口未更换且顶层文档仍存活，再统一回传聚合结果。
 *
 * @param from 命令入口顶层文档
 * @param command 宿主发来的批量命令
 */
function batch(from: Peer, command: Command) {
  const source = relay
  const { requestId } = command
  pendingBatches.add(requestId)
  function request<T>(to: Peer, method: string, payload: Payload) {
    return new Promise<T>((resolve, reject) => {
      const id = randomId()
      // 5.5 秒单文档超时保护，防止某个卡死的跨域子 iframe 永久拖住整页发现或预览
      const timeout = setTimeout(() => {
        pendingRequests.delete(id)
        reject(Error('DOCUMENT_TIMEOUT'))
      }, 5500)
      pendingRequests.set(id, {
        from,
        to,
        method,
        complete(message) {
          clearTimeout(timeout)
          if (!message.ok) reject(Error(message.error || 'COMMAND_FAILED'))
          else resolve(message.value as T)
        },
      })
      try {
        to.port.postMessage({ kind: 'command', ...address(to), requestId: id, method, payload })
      } catch (error) {
        clearTimeout(timeout)
        pendingRequests.delete(id)
        reject(error)
      }
    })
  }
  function finish(result: object) {
    if (source !== relay) return
    pendingBatches.delete(requestId)
    if (!scopeOf(from)) result = { ok: false, error: 'DOCUMENT_GONE' }
    send({ kind: 'result', ...address(from), requestId, ...result })
  }
  dispatchBatch(from, command, request).then(
    (value) => finish({ ok: true, value }),
    (error) =>
      finish({ ok: false, error: error instanceof Error ? error.message : 'COMMAND_FAILED' }),
  )
}

/**
 * 校验并分发一条来自宿主的控制命令：
 * 1. 方法名白名单校验；
 * 2. 目标文档存在且 `documentEpoch` 严格匹配（拒绝已导航失效的文档）；
 * 3. `requestId` 去重防重放；
 * 4. 分流到批量聚合、`policy.apply`、全标签页清理或按指纹根链单播转发。
 *
 * @param command 宿主发来的控制命令
 */
function dispatch(command: Command) {
  const { requestId, method } = command
  const fail = (error: string) =>
    send({ kind: 'result', ...address(command), requestId, ok: false, error })
  if (!controlMethods.has(method)) return fail('UNKNOWN_METHOD')
  const from = peers.get(routeKey(command))
  // 严格校验文档纪元：同一 tab/frame 重载后会换发新 documentEpoch，旧命令绝不作用于新文档
  if (!from || from.documentEpoch !== command.documentEpoch) return fail('STALE_DOCUMENT')
  if (pendingRequests.has(requestId) || pendingBatches.has(requestId))
    return fail('DUPLICATE_REQUEST')
  if (batchMethods.has(method)) return batch(from, command)
  if (method === 'policy.apply') {
    if (from.frame) return fail('TOP_FRAME_REQUIRED')
    // 宿主侧传来的最新顶层 URL 同步更新到顶层 peer，以追踪 SPA pushState/replaceState 路径变化
    from.url = new URL(command.payload?.url ?? from.url.href)
    activeTargets.set(from.tab, command.payload?.targets ?? [])
    distribute(from.tab)
    return send({ kind: 'result', ...address(from), requestId, ok: true, value: { ok: true } })
  }
  // 清除预览或关闭临时屏蔽时，广播给同标签页内所有其他子文档同步清理，防止子 frame 残留高亮/试用遮罩
  if (method === 'matcher.clear' || (method === 'matcher.block' && !command.payload?.enabled)) {
    command.payload = {}
    for (const peer of peers.values()) {
      if (peer.tab === from.tab && peer !== from)
        peer.port.postMessage({ ...command, ...address(peer), requestId: '' })
    }
  }
  const scope = scopeFor(command.payload)
  const to = scope ? findFrame(from, scope) : from
  if (!to) return fail('ROOT_UNAVAILABLE')
  pendingRequests.set(requestId, { from, to, method })
  // 30 秒后兜底回收孤立请求记录，避免内存泄漏
  setTimeout(() => pendingRequests.delete(requestId), 30000)
  to.port.postMessage({ ...command, ...address(to) })
}

/**
 * 接收目标内容脚本返回的命令结果，验证请求归属后转发给宿主（或交付批量回调）。
 * 若命令为 `capture.snapshot` 且执行在子 frame 内，沿父链累加各层 iframe 偏移，
 * 将局部矩形换算为顶层视口坐标以便 Electron 精确裁剪截图。
 *
 * @param peer 回传结果的内容脚本节点
 * @param message 结果载荷
 */
function receiveResult(peer: Peer, message: DocumentResult) {
  const entry = pendingRequests.get(message.requestId)
  if (!entry || entry.to !== peer) return
  pendingRequests.delete(message.requestId)
  if (entry.complete) return entry.complete(message)
  if (entry.method === 'capture.snapshot' && message.value && message.ok) {
    const { rect } = message.value
    if (peer.frame && scopeOf(peer)) {
      message.value.url = entry.from.url.href
      let frame = peer
      while (rect && frame.parent && frame.via) {
        rect.x += frame.via.x
        rect.y += frame.via.y
        frame = frame.parent
      }
    }
  }
  send({ ...message, ...address(entry.from) })
}

/**
 * 完成新文档端口的首次握手（绑定 `documentEpoch`），替换并清理同槽位旧文档，再向宿主广播上线。
 *
 * @param peer 待注册的文档节点
 * @param epoch 内容脚本声明的文档纪元
 */
function registerDocument(peer: Peer, epoch: string) {
  const old = peers.get(routeKey(peer))
  if (old) disconnect(old)
  peer.documentEpoch = epoch
  peers.set(routeKey(peer), peer)
  announce(peer)
}

/**
 * 处理父文档上报的子 iframe 拓扑链接；关联成功后刷新同标签页内所有子文档的作用域绑定，
 * 并立即重新分发长期策略，使重建后的子文档自动恢复屏蔽。
 *
 * @param parent 父文档节点
 * @param link 子 iframe 链接信息
 */
function registerChild(parent: Peer, link: Link) {
  if (!linkChild(parent, link)) return
  for (const peer of peers.values()) if (peer.tab === parent.tab && peer.frame) bind(peer)
  distribute(parent.tab)
}

/**
 * 同步父文档滚动/缩放/屏蔽更新后子 iframe 的最新相对偏移与遮挡状态；
 * 当父级屏蔽覆盖住整个 iframe 时，向子文档发送 `cover` 通知以阻断其内部交互并抑制重复绘制。
 *
 * @param parent 父文档节点
 * @param message 含最新偏移与 `covered` 状态的子帧更新消息
 */
function updateChild(parent: Peer, message: Link & { covered: boolean }) {
  const child = [...peers.values()].find(
    (peer) => peer.parent === parent && peer.documentEpoch === message.childEpoch,
  )
  if (!child?.via) return
  child.via.x = message.x
  child.via.y = message.y
  if (child.covered === message.covered) return
  child.covered = message.covered
  child.port.postMessage({ kind: 'cover', covered: child.covered })
}

/**
 * 为已通过鉴权的文档端口挂载消息与断连监听器。
 *
 * @param peer 新建立的文档端口描述对象
 */
function connectDocument(peer: Peer) {
  peer.port.onDisconnect.addListener(() => disconnect(peer))
  peer.port.onMessage.addListener((message) => {
    if (message.kind === 'hello' && !peer.documentEpoch)
      return registerDocument(peer, message.documentEpoch)
    // 未完成握手或已被同槽位新文档取代的端口消息一律丢弃
    if (!peer.documentEpoch || peers.get(routeKey(peer)) !== peer) return
    switch (message.kind) {
      case 'link':
        return registerChild(peer, message)
      case 'frame-state':
        return updateChild(peer, message)
      case 'result':
        return receiveResult(peer, message)
      case 'event':
        // 未完成父链绑定的游离文档禁止向外发送采集或匹配事件（取消和报错事件除外）
        if (!scopeOf(peer) && !['capture.cancelled', 'capture.error'].includes(message.type)) return
        if (message.type === 'policy.status') {
          peer.hits = message.payload.ids
          return publishStatus(peer.tab)
        }
        send({ kind: 'event', type: message.type, payload: message.payload, ...address(peer) })
    }
  })
}

/**
 * 绑定受信任中继页端口：
 * - 断线时立刻中断所有在途请求，并向所有页面下发 `revoke` 撤回点选、临时预览与试用屏蔽（不影响长期策略）；
 * - 连通后立刻把当前全部已注册文档重新 `announce` 给新中继。
 *
 * @param port 中继页连接端口
 */
function connectRelay(port: chrome.runtime.Port) {
  relay = port
  port.onDisconnect.addListener(() => {
    if (relay !== port) return
    relay = undefined
    for (const [requestId, entry] of pendingRequests)
      entry.complete?.({ kind: 'result', requestId, ok: false, error: 'RELAY_DISCONNECTED' })
    pendingRequests.clear()
    pendingBatches.clear()
    for (const peer of peers.values()) {
      try {
        peer.port.postMessage({ kind: 'revoke' })
      } catch {
        /* 页面已卸载。 */
      }
    }
  })
  port.onMessage.addListener((command: Command) => {
    if (port !== relay || command.kind !== 'command') return
    try {
      dispatch(command)
    } catch (error) {
      send({
        kind: 'result',
        ...address(command),
        requestId: command.requestId,
        ok: false,
        error: String(error),
      })
    }
  })
  for (const peer of peers.values()) announce(peer)
}

// 仅接受来自本扩展自身的端口连接：区分受信任中继页（relay.html）与 HTTP/HTTPS 文档内容脚本
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender
  if (!sender || sender.id !== chrome.runtime.id) return port.disconnect()
  if (port.name === 'relay' && sender.url === chrome.runtime.getURL('relay.html'))
    return connectRelay(port)
  if (
    port.name !== 'document' ||
    !sender.url?.match(/^https?:\/\//) ||
    sender.tab?.id === undefined ||
    sender.frameId === undefined
  )
    return port.disconnect()
  const peer: Peer = {
    port,
    tab: sender.tab.id,
    frame: sender.frameId,
    documentEpoch: '',
    url: new URL(sender.url),
  }
  connectDocument(peer)
})
