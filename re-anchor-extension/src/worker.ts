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
  type Scope,
} from './wire'
import { batchMethods, dispatchBatch } from './batch'

interface PendingRequest {
  from: Peer
  to: Peer
  method: string
  originalScope?: Scope
  complete?: (message: DocumentResult) => void
}
interface DocumentResult {
  kind: 'result'
  requestId: string
  ok: boolean
  error?: string
  value?: {
    candidates?: { fingerprint: { scope: Scope } }[]
    rect?: { x: number; y: number }
    url?: string
  }
}
interface ActivePage {
  visit: string
  targets: Guard[]
  url: string
}

const pendingRequests = new Map<string, PendingRequest>()
const pendingBatches = new Set<string>()
const activePages = new Map<number, ActivePage>()
let relay: chrome.runtime.Port | undefined
const tabRoot = (tab: number) => peers.get(routeKey({ tab, frame: 0 }))

function send(message: object) {
  try {
    relay?.postMessage(message)
  } catch {
    /* 新中继会重新收到全部已连接文档。 */
  }
}
function bind(peer: Peer) {
  const scope = scopeOf(peer)
  if (scope) peer.port.postMessage({ kind: 'bind', scope })
}
function announce(peer: Peer) {
  send({ kind: 'hello', ...address(peer), url: peer.url.href })
  bind(peer)
}

function publishStatus(tab: number) {
  const top = tabRoot(tab)
  if (!top) return
  const ids = new Set<string>()
  for (const peer of peers.values()) {
    if (peer.tab === tab && scopeOf(peer)) for (const id of peer.hits ?? []) ids.add(id)
  }
  send({ kind: 'event', type: 'policy.status', payload: { ids: [...ids] }, ...address(top) })
}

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
  if (!peer.frame) activePages.delete(peer.tab)
  else if (peer.hits?.length) publishStatus(peer.tab)
  send({ kind: 'gone', ...address(peer) })
}

// 完整 URL 只在宿主中筛选一次。每次只在已关联的 frame 内运行自己的规则。
function distribute(tab: number) {
  const top = tabRoot(tab)
  const state = activePages.get(tab)
  if (!top || !state) return
  const groups = new Map<Peer, Guard[]>()
  for (const peer of peers.values()) {
    if (peer.tab !== tab || !scopeOf(peer)) continue
    // 顶层 SPA 切换地址不会重新连接子文档，下次点选前同步其顶层上下文。
    if (peer.frame) bind(peer)
    groups.set(peer, [])
  }
  for (const target of state.targets) {
    if (!target.fingerprint?.scope) continue
    const copy = structuredClone(target)
    const scope = copy.fingerprint.scope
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
      payload: { targets, visit: state.visit },
    })
  }
}

function batch(from: Peer, command: Command) {
  const source = relay
  const { requestId } = command
  pendingBatches.add(requestId)
  function request<T>(to: Peer, method: string, payload: Payload) {
    return new Promise<T>((resolve, reject) => {
      const id = randomId()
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

function dispatch(command: Command) {
  const { requestId, method } = command
  const fail = (error: string) =>
    send({ kind: 'result', ...address(command), requestId, ok: false, error })
  if (!controlMethods.has(method)) return fail('UNKNOWN_METHOD')
  const from = peers.get(routeKey(command))
  if (!from || from.documentEpoch !== command.documentEpoch) return fail('STALE_DOCUMENT')
  if (pendingRequests.has(requestId) || pendingBatches.has(requestId))
    return fail('DUPLICATE_REQUEST')
  if (batchMethods.has(method)) return batch(from, command)
  if (method === 'policy.apply') {
    if (from.frame) return fail('TOP_FRAME_REQUIRED')
    const url = command.payload?.url ?? from.url.href
    const current = activePages.get(from.tab)
    const visit = current?.url === url ? current.visit : randomId()
    from.url = new URL(url)
    activePages.set(from.tab, { visit, url, targets: command.payload?.targets ?? [] })
    distribute(from.tab)
    return send({ kind: 'result', ...address(from), requestId, ok: true, value: { ok: true } })
  }
  if (method === 'matcher.clear' || (method === 'matcher.block' && !command.payload?.enabled)) {
    command.payload = {}
    for (const peer of peers.values()) {
      if (peer.tab === from.tab && peer !== from)
        peer.port.postMessage({ ...command, ...address(peer), requestId: '' })
    }
  }
  const scope = scopeFor(command.payload)
  const originalScope = method === 'matcher.propose' && scope ? structuredClone(scope) : undefined
  const to = scope ? findFrame(from, scope) : from
  if (!to) return fail('ROOT_UNAVAILABLE')
  pendingRequests.set(requestId, { from, to, method, originalScope })
  setTimeout(() => pendingRequests.delete(requestId), 30000)
  to.port.postMessage({ ...command, ...address(to) })
}

function receiveResult(peer: Peer, message: DocumentResult) {
  const entry = pendingRequests.get(message.requestId)
  if (!entry || entry.to !== peer) return
  pendingRequests.delete(message.requestId)
  if (entry.complete) return entry.complete(message)
  if (entry.originalScope && message.ok) {
    for (const candidate of message.value?.candidates ?? [])
      candidate.fingerprint.scope = entry.originalScope
  }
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

function registerDocument(peer: Peer, epoch: string) {
  const old = peers.get(routeKey(peer))
  if (old) disconnect(old)
  peer.documentEpoch = epoch
  peers.set(routeKey(peer), peer)
  announce(peer)
}
function registerChild(parent: Peer, link: Link) {
  if (!linkChild(parent, link)) return
  for (const peer of peers.values()) if (peer.tab === parent.tab && peer.frame) bind(peer)
  distribute(parent.tab)
}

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

function connectDocument(peer: Peer) {
  peer.port.onDisconnect.addListener(() => disconnect(peer))
  peer.port.onMessage.addListener((message) => {
    if (message.kind === 'hello' && !peer.documentEpoch)
      return registerDocument(peer, message.documentEpoch)
    if (!peer.documentEpoch || peers.get(routeKey(peer)) !== peer) return
    switch (message.kind) {
      case 'link':
        return registerChild(peer, message)
      case 'frame-state':
        return updateChild(peer, message)
      case 'result':
        return receiveResult(peer, message)
      case 'event':
        if (!scopeOf(peer) && !['capture.cancelled', 'capture.error'].includes(message.type)) return
        if (message.type === 'policy.status') {
          peer.hits = message.payload.ids
          return publishStatus(peer.tab)
        }
        send({ kind: 'event', type: message.type, payload: message.payload, ...address(peer) })
    }
  })
}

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
