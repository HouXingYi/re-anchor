/**
 * @file 后台文档端口注册表与跨 frame 根链路由解析器。
 *
 * 上下游位置：
 * - 上游：由 `background/worker.ts` 在文档连接、断开及上报 `link` 拓扑时维护 `peers` 注册表。
 * - 下游：供 `background/worker.ts` 与 `background/batch.ts` 调用，完成文档归属校验、父子 frame 关联、
 *   完整根链（`Scope`）拼接以及目标子 frame 的唯一匹配与作用域裁剪。
 */
import type { RootHop } from '@re-anchor/matcher'
import type { Link, Payload, Route, Scope } from '../protocol/wire'

/** 表示一个已连接到 Service Worker 的页面文档（顶层页面或任意层级 iframe）。 */
export interface Peer extends Route {
  /** 与该内容脚本实例对应的长连接端口。 */
  port: chrome.runtime.Port
  /** 该文档当前的完整 URL（顶层 SPA 导航后会由宿主同步刷新）。 */
  url: URL
  /** 已建立拓扑关系的直接父文档；顶层文档（`frame === 0`）无此字段。 */
  parent?: Peer
  /** 父文档上报的 iframe 定位与偏移信息，用于根链拼接和跨 frame 坐标换算。 */
  via?: Link
  /** 标记当前子 iframe 元素在父文档中是否被屏蔽遮挡，决定子文档是否整帧阻断交互。 */
  covered?: boolean
  /** 该文档当前实际生效的长期策略目标 ID 列表，用于跨文档汇总 `policy.status`。 */
  hits?: string[]
}

/** 全部在线文档端口注册表，键为 `${tab}/${frame}`。 */
export const peers = new Map<string, Peer>()

/**
 * 生成标签页与 frame 的联合注册键，用于唯一索引某槽位上的当前文档。
 *
 * @param route 包含 `tab` 与 `frame` 的路由片段
 * @returns 形如 `<tab>/<frame>` 的索引键
 */
export const routeKey = (route: Pick<Route, 'tab' | 'frame'>) => route.tab + '/' + route.frame

/**
 * 提取纯路由地址三元组（`tab`、`frame`、`documentEpoch`），用于构造跨端协议消息头。
 *
 * @param route 含完整路由字段的对象
 * @returns 仅包含路由三元组的新对象
 */
export const address = ({ tab, frame, documentEpoch }: Route) => ({ tab, frame, documentEpoch })

/**
 * 递归计算某个文档相对于顶层页面的完整作用域（`Scope`）。
 * 导航后同一 `tab/frame` 槽位可能已被新文档覆盖；只有沿父链仍能无环回溯到当前顶层端口的文档才被视为有效，
 * 避免游离或已过期的子文档继续消费命令或上报状态。
 *
 * @param peer 待解析的文档节点
 * @param visited 递归防环集合
 * @returns 完整的顶层作用域与累加根链；若文档已失效或父链未就绪则返回 `undefined`
 */
export function scopeOf(peer: Peer, visited = new Set<Peer>()): Scope | undefined {
  if (peers.get(routeKey(peer)) !== peer || visited.has(peer)) return
  if (!peer.frame) return { origin: peer.url.origin, pathPrefix: peer.url.pathname, roots: [] }
  if (!peer.parent || !peer.via) return
  visited.add(peer)
  const top = scopeOf(peer.parent, visited)
  return top && { ...top, roots: [...top.roots, ...peer.via.roots] }
}

/**
 * 根据父文档上报的 `link` 消息将子文档挂载到父文档之下。
 * 校验同标签页、非顶层、`documentEpoch` 一致、origin 一致且未被其他父文档占用，防止跨源伪造挂载。
 *
 * @param parent 上报该 iframe 链接的父文档
 * @param link 父文档采集到的子 iframe 纪元、来源、根链及偏移
 * @returns 是否成功建立或刷新了父子链接
 */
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

/**
 * 判断单个根链跳点（`openShadow` 或 `frame`）是否与指纹期望一致。
 * 对 `frame` 跳点额外严格校对 `origin` 与可选 `pathHint` 前缀，拒绝跨源错配。
 *
 * @param actual 当前页面拓扑中的实际根跳点
 * @param expected 指纹作用域中记录的期望根跳点
 * @returns 两跳点是否语义一致
 */
function matchesHop(actual: RootHop, expected: RootHop) {
  if (actual.kind !== expected.kind || actual.host.css !== expected.host.css) return false
  if (actual.kind !== 'frame') return true
  if (expected.kind !== 'frame' || expected.origin !== actual.origin) return false
  return !expected.pathHint || actual.pathHint?.startsWith(expected.pathHint)
}

/**
 * 从命令载荷中提取单指纹携带的作用域，供路由分发使用。
 *
 * @param payload 命令载荷
 * @returns 指纹作用域（无指纹时返回 `undefined`）
 */
export function scopeFor(payload?: Payload) {
  return payload?.fingerprint?.scope
}

/**
 * 根据指纹中的完整作用域，在当前标签页内定位唯一目标文档（顶层或嵌套跨源 iframe），
 * 并在命中子 frame 后**就地裁剪** `scope` 为子文档本地作用域（仅保留最后一层 frame 之后的 `openShadow` 跳点）。
 *
 * @param from 命令入口所在的顶层文档
 * @param scope 指纹作用域（若命中子 frame，其 `origin`、`pathPrefix`、`roots` 会被改写为子文档本地视图）
 * @returns 唯一匹配的目标文档；缺失、跨源不符或出现多文档歧义时返回 `undefined`（不做猜测）
 */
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
  // 严格要求唯一命中：缺失或存在多个同结构 frame 时直接放弃路由，避免误操作
  if (matches.length !== 1) return

  // 只缩短本次转发的作用域。最后一层 frame 之前的根已由端口路由解析，
  // 余下的开放组件交给目标文档自己的 DOM 适配器。
  const destination = matches[0]
  scope.origin = destination.url.origin
  scope.pathPrefix = destination.url.pathname
  scope.roots = scope.roots.slice(lastFrame + 1)
  return destination
}
