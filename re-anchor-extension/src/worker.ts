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
import { controlMethods, ACTION_TTL_MS, type Command, type Link, type Scope } from './wire'

interface PendingRequest {
  from: Peer
  to: Peer
  method: string
  originalScope?: Scope
}
interface DocumentResult {
  kind: 'result'
  requestId: string
  ok: boolean
  error?: string
  value?: { token?: string; candidates?: { fingerprint: { scope: Scope } }[] }
}

const pendingRequests = new Map<string, PendingRequest>()
const actionOwners = new Map<string, Peer>()
const lastTarget = new Map<number, Peer>()
const watches = new Map<number, Command>()
let relay: chrome.runtime.Port | undefined

function send(message: object) {
  try {
    relay?.postMessage(message)
  } catch {
    // 中继重连时会重新上报现有文档。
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

function disconnect(peer: Peer) {
  if (peers.get(routeKey(peer)) !== peer) return
  peers.delete(routeKey(peer))
  for (const [id, entry] of pendingRequests) {
    if (entry.from === peer || entry.to === peer) {
      pendingRequests.delete(id)
      send({
        kind: 'result',
        ...address(entry.from),
        requestId: id,
        ok: false,
        error: 'DOCUMENT_GONE',
      })
    }
  }
  for (const [token, dest] of actionOwners) if (dest === peer) actionOwners.delete(token)
  if (lastTarget.get(peer.tab) === peer) lastTarget.delete(peer.tab)
  send({ kind: 'gone', ...address(peer) })
}

function selectDestination(from: Peer, command: Command) {
  if (command.method === 'replay.perform') {
    const token = command.payload?.token ?? ''
    const owner = actionOwners.get(token)
    if (!owner || owner.tab !== from.tab || !scopeOf(owner)) return
    actionOwners.delete(token)
    lastTarget.set(from.tab, owner)
    return owner
  }
  const scope = scopeFor(command.payload)
  if (scope) return findFrame(from, scope)
  if (command.method === 'replay.check') return lastTarget.get(from.tab) ?? from
  return from
}

function updateWatches(from: Peer, command: Command, restoring: boolean) {
  const blocking = command.method === 'matcher.block'
  if (blocking && command.payload?.enabled) {
    if (!restoring) watches.set(from.tab, structuredClone(command))
    return
  }
  if (blocking) watches.delete(from.tab)
  if (!blocking && command.method !== 'matcher.clear') return

  // 解除时广播至每个子文档，只有顶层请求需要应答。
  for (const peer of peers.values()) {
    if (peer.tab === from.tab && peer !== from) {
      peer.port.postMessage({ ...command, ...address(peer), requestId: '' })
    }
  }
  command.payload = {}
}

function dispatch(command: Command, restoring = false) {
  const { requestId, method } = command
  const fail = (error: string) => {
    if (!restoring) send({ kind: 'result', ...address(command), requestId, ok: false, error })
  }
  if (!controlMethods.has(method)) return fail('UNKNOWN_METHOD')
  const from = peers.get(routeKey(command))
  if (!from || from.documentEpoch !== command.documentEpoch) return fail('STALE_DOCUMENT')

  updateWatches(from, command, restoring)
  const originalScope =
    method === 'matcher.propose' ? structuredClone(command.payload?.fingerprint?.scope) : undefined
  let to = selectDestination(from, command)
  if (!to && ['replay.locate', 'replay.check', 'matcher.preview'].includes(method)) {
    // 重定向可能以登录页替换整个根链。此时顶层只做登录判定，不执行定位。
    command.routeUnavailable = true
    to = from
  }
  if (!to) return fail(method === 'replay.perform' ? 'STALE_ACTION' : 'ROOT_UNAVAILABLE')
  if (!restoring) {
    if (pendingRequests.has(requestId)) return fail('DUPLICATE_REQUEST')
    pendingRequests.set(requestId, { from, to, method, originalScope })
    setTimeout(() => pendingRequests.delete(requestId), 30_000)
  }
  to.port.postMessage({ ...command, ...address(to), requestId: restoring ? '' : requestId })
}

function restoreWatch(tab: number) {
  const active = watches.get(tab)
  const top = peers.get(routeKey({ tab, frame: 0 }))
  if (active && top) dispatch({ ...structuredClone(active), ...address(top) }, true)
}

function receiveResult(peer: Peer, message: DocumentResult) {
  const entry = pendingRequests.get(message.requestId)
  if (!entry || entry.to !== peer) return
  pendingRequests.delete(message.requestId)
  if (entry.originalScope && message.ok) {
    for (const candidate of message.value?.candidates ?? []) {
      candidate.fingerprint.scope = entry.originalScope
    }
  }
  const token = message.value?.token
  if (entry.method === 'replay.locate' && token) {
    actionOwners.set(token, peer)
    setTimeout(() => actionOwners.delete(token), ACTION_TTL_MS)
  }
  send({ ...message, ...address(entry.from) })
}

function registerDocument(peer: Peer, epoch: string) {
  const old = peers.get(routeKey(peer))
  if (old) disconnect(old)
  peer.documentEpoch = epoch
  peers.set(routeKey(peer), peer)
  announce(peer)
  restoreWatch(peer.tab)
}

function registerChild(parent: Peer, link: Link) {
  if (!linkChild(parent, link)) return
  // 新接入的文档可能补全多个后代的父链。
  for (const peer of peers.values()) {
    if (peer.tab === parent.tab && peer.frame) bind(peer)
  }
  restoreWatch(parent.tab)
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
      case 'result':
        return receiveResult(peer, message)
      case 'event':
        if (scopeOf(peer))
          send({ kind: 'event', type: message.type, payload: message.payload, ...address(peer) })
    }
  })
}

function connectRelay(port: chrome.runtime.Port) {
  relay = port
  port.onDisconnect.addListener(() => {
    if (relay === port) relay = undefined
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
  if (port.name === 'relay' && sender.url === chrome.runtime.getURL('relay.html')) {
    return connectRelay(port)
  }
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
