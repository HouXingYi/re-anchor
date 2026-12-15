import type { RootHop } from '@re-anchor/matcher'
import type { Link, Payload, Route, Scope } from './wire'

export interface Peer extends Route {
  port: chrome.runtime.Port
  url: URL
  parent?: Peer
  via?: Link
  covered?: boolean
  hits?: string[]
}
export const peers = new Map<string, Peer>()
export const routeKey = (route: Pick<Route, 'tab' | 'frame'>) => route.tab + '/' + route.frame
export const address = ({ tab, frame, documentEpoch }: Route) => ({ tab, frame, documentEpoch })

// 导航后同一 tab/frame 可能已有新文档。只有沿父链仍能回到当前顶层端口的文档可用。
export function scopeOf(peer: Peer, visited = new Set<Peer>()): Scope | undefined {
  if (peers.get(routeKey(peer)) !== peer || visited.has(peer)) return
  if (!peer.frame) return { origin: peer.url.origin, pathPrefix: peer.url.pathname, roots: [] }
  if (!peer.parent || !peer.via) return
  visited.add(peer)
  const top = scopeOf(peer.parent, visited)
  return top && { ...top, roots: [...top.roots, ...peer.via.roots] }
}

export function linkChild(parent: Peer, link: Link) {
  const child = [...peers.values()].find(
    (peer) =>
      peer.tab === parent.tab &&
      peer.frame !== 0 &&
      peer.documentEpoch === link.childEpoch &&
      peer.url.origin === link.origin,
  )
  if (!child || child === parent || (child.parent && child.parent !== parent)) return false
  child.parent = parent
  child.via = link
  return true
}

function matchesHop(actual: RootHop, expected: RootHop) {
  if (actual.kind !== expected.kind || actual.host.css !== expected.host.css) return false
  if (actual.kind !== 'frame') return true
  if (expected.kind !== 'frame' || expected.origin !== actual.origin) return false
  return !expected.pathHint || actual.pathHint?.startsWith(expected.pathHint)
}

export function scopeFor(payload?: Payload) {
  return payload?.fingerprint?.scope
}

export function findFrame(from: Peer, scope: Scope) {
  if (scope.origin !== from.url.origin) return
  const lastFrame = scope.roots.map((hop) => hop.kind).lastIndexOf('frame')
  // 顶层 SPA 的地址可能已通过 pushState 改变。由 SDK 按当前文档地址执行路径检查。
  if (lastFrame < 0) return from
  if (!from.url.pathname.startsWith(scope.pathPrefix)) return
  const matches = [...peers.values()].filter((peer) => {
    if (peer.tab !== from.tab) return false
    const route = scopeOf(peer)
    return (
      route?.roots.length === lastFrame + 1 &&
      route.roots.every((actual, index) => matchesHop(actual, scope.roots[index]))
    )
  })
  if (matches.length !== 1) return

  // 只缩短本次转发的作用域。最后一层 frame 之前的根已由端口路由解析，
  // 余下的开放组件交给目标文档自己的 DOM 适配器。
  const destination = matches[0]
  scope.origin = destination.url.origin
  scope.pathPrefix = destination.url.pathname
  scope.roots = scope.roots.slice(lastFrame + 1)
  return destination
}
