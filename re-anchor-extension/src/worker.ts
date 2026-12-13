import { controlMethods, type Command, type Link, type Payload, type Route, type Scope } from './wire'

interface Peer extends Route {
  port: chrome.runtime.Port
  url: URL
  parent?: Peer
  via?: Link
}
const peers = new Map<string, Peer>()
const key = (route: Pick<Route, 'tab' | 'frame'>) => route.tab + '/' + route.frame
const address = ({ tab, frame, documentEpoch }: Route) => ({ tab, frame, documentEpoch })
const forwarded = new Map<string, { from: Peer; to: Peer; method: string; originalScope?: Scope }>()
const actions = new Map<string, Peer>()
const lastTarget = new Map<number, Peer>()
const watches = new Map<number, Command>()
let relay: chrome.runtime.Port | undefined

function send(msg: object) {
  try { relay?.postMessage(msg) } catch { /* a new relay will enumerate documents */ }
}
function scopeOf(peer: Peer, visited = new Set<Peer>()): Scope | undefined {
  if (peers.get(key(peer)) !== peer || visited.has(peer)) return
  if (!peer.frame) return { origin: peer.url.origin, pathPrefix: peer.url.pathname, roots: [] }
  if (!peer.parent || !peer.via) return
  visited.add(peer)
  const top = scopeOf(peer.parent, visited)
  return top && { ...top, roots: [...top.roots, ...peer.via.roots] }
}
function announce(peer: Peer) {
  send({ kind: 'hello', ...address(peer), url: peer.url.href })
  const scope = scopeOf(peer)
  if (scope) peer.port.postMessage({ kind: 'bind', scope })
}
function disconnect(peer: Peer) {
  if (peers.get(key(peer)) !== peer) return
  peers.delete(key(peer))
  for (const [id, entry] of forwarded) {
    if (entry.from === peer || entry.to === peer) {
      forwarded.delete(id)
      send({ kind: 'result', ...address(entry.from), requestId: id, ok: false, error: 'DOCUMENT_GONE' })
    }
  }
  for (const [token, dest] of actions) if (dest === peer) actions.delete(token)
  if (lastTarget.get(peer.tab) === peer) lastTarget.delete(peer.tab)
  send({ kind: 'gone', ...address(peer) })
}
function scopeFor(payload: Payload) {
  return payload.fingerprint?.scope ?? payload.locator?.scope ?? payload.assertion?.scope
}
function select(from: Peer, command: Command): Peer | undefined {
  const payload = command.payload || {}
  if (command.method === 'replay.perform') {
    const token = payload.token ?? ''
    const action = actions.get(token)
    if (!action || action.tab !== from.tab || !scopeOf(action)) return
    actions.delete(token)
    lastTarget.set(from.tab, action)
    return action
  }
  const scope = scopeFor(payload)
  if (!scope) return command.method === 'replay.check' ? lastTarget.get(from.tab) ?? from : from
  if (scope.origin !== from.url.origin || !from.url.pathname.startsWith(scope.pathPrefix)) return
  const end = scope.roots.map(h => h.kind).lastIndexOf('frame')
  if (end < 0) return from
  const targets = [...peers.values()].filter(peer => {
    if (peer.tab !== from.tab) return false
    const route = scopeOf(peer)
    return route?.roots.length === end + 1 && route.roots.every((actual, i) => {
      const expected = scope.roots[i]
      if (actual.kind !== expected.kind || actual.host.css !== expected.host.css) return false
      return actual.kind !== 'frame' || (expected.kind === 'frame' && expected.origin === actual.origin &&
        (!expected.pathHint || actual.pathHint?.startsWith(expected.pathHint)))
    })
  })
  if (targets.length !== 1) return
  const dest = targets[0]
  // Only the trailing Shadow hops are local to this destination.
  scope.origin = dest.url.origin
  scope.pathPrefix = dest.url.pathname
  scope.roots = scope.roots.slice(end + 1)
  return dest
}

function dispatch(command: Command, silent = false) {
  const { requestId, method } = command
  const fail = (error: string) => {
    if (!silent) send({ kind: 'result', ...address(command), requestId, ok: false, error })
  }
  if (!controlMethods.has(method)) return fail('UNKNOWN_METHOD')
  const from = peers.get(key(command))
  if (!from || from.documentEpoch !== command.documentEpoch) return fail('STALE_DOCUMENT')
  if (method === 'matcher.block') {
    if (command.payload?.enabled && !silent) watches.set(from.tab, structuredClone(command))
    if (!command.payload?.enabled) watches.delete(from.tab)
  }
  if (method === 'matcher.clear' || (method === 'matcher.block' && !command.payload?.enabled)) {
    for (const peer of peers.values()) if (peer.tab === from.tab && peer !== from) {
      peer.port.postMessage({ ...command, ...address(peer), requestId: '' })
    }
    command.payload = {}
  }
  const originalScope = method === 'matcher.propose' ? structuredClone(command.payload?.fingerprint?.scope) : undefined
  let to = select(from, command)
  // A redirect can replace the whole expected frame tree by a login page.
  // The fallback only classifies a visible challenge; it never runs a locator.
  if (!to && ['replay.locate', 'replay.check', 'matcher.preview'].includes(method)) {
    command.routeUnavailable = true
    to = from
  }
  if (!to) return fail(method === 'replay.perform' ? 'STALE_ACTION' : 'ROOT_UNAVAILABLE')
  if (!silent) {
    if (forwarded.has(requestId)) return fail('DUPLICATE_REQUEST')
    forwarded.set(requestId, { from, to, method, originalScope })
    setTimeout(() => forwarded.delete(requestId), 30000)
  }
  to.port.postMessage({ ...command, ...address(to), requestId: silent ? '' : requestId })
}

function restoreWatch(tab: number) {
  const active = watches.get(tab), top = peers.get(tab + '/0')
  if (active && top) dispatch({ ...structuredClone(active), ...address(top) }, true)
}

chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender
  if (!sender || sender.id !== chrome.runtime.id) return port.disconnect()
  if (port.name === 'relay' && sender.url === chrome.runtime.getURL('relay.html')) {
    relay = port
    port.onDisconnect.addListener(() => { if (relay === port) relay = undefined })
    port.onMessage.addListener((command: Command) => {
      if (port === relay && command.kind === 'command') {
        try { dispatch(command) } catch (e) {
          send({ kind: 'result', ...address(command), requestId: command.requestId, ok: false, error: String(e) })
        }
      }
    })
    for (const peer of peers.values()) announce(peer)
    return
  }
  if (port.name !== 'document' || !sender.url?.match(/^https?:\/\//) ||
      sender.tab?.id === undefined || sender.frameId === undefined) return port.disconnect()
  const peer: Peer = { port, tab: sender.tab.id, frame: sender.frameId, documentEpoch: '', url: new URL(sender.url) }
  port.onDisconnect.addListener(() => disconnect(peer))
  port.onMessage.addListener(message => {
    if (message.kind === 'hello' && !peer.documentEpoch) {
      const old = peers.get(key(peer))
      if (old) disconnect(old)
      peer.documentEpoch = message.documentEpoch
      peers.set(key(peer), peer)
      announce(peer)
      restoreWatch(peer.tab)
      return
    }
    if (!peer.documentEpoch || peers.get(key(peer)) !== peer) return
    if (message.kind === 'link') {
      const child = [...peers.values()].find(p => p.tab === peer.tab && p.frame &&
        p.documentEpoch === message.childEpoch && p.url.origin === message.origin)
      if (!child || child === peer || (child.parent && child.parent !== peer)) return
      child.parent = peer
      child.via = message
      for (const target of peers.values()) if (target.tab === peer.tab && target.frame) {
        const scope = scopeOf(target)
        if (scope) target.port.postMessage({ kind: 'bind', scope })
      }
      restoreWatch(peer.tab)
    } else if (message.kind === 'event') {
      if (scopeOf(peer)) send({ kind: 'event', type: message.type, payload: message.payload, ...address(peer) })
    } else if (message.kind === 'result') {
      const entry = forwarded.get(message.requestId)
      if (!entry || entry.to !== peer) return
      forwarded.delete(message.requestId)
      if (entry.originalScope && message.ok) {
        for (const candidate of message.value.candidates) candidate.fingerprint.scope = entry.originalScope
      }
      if (entry.method === 'replay.locate' && message.value?.token) {
        const token = message.value.token
        actions.set(token, peer)
        setTimeout(() => actions.delete(token), 15000)
      }
      send({ ...message, ...address(entry.from) })
    }
  })
})
