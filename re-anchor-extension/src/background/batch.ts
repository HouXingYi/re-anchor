/**
 * @file 后台跨文档批量命令编排器，负责聚合同一标签页内顶层与所有嵌套 iframe 的发现、解析、取证与预览请求。
 *
 * 上下游位置：
 * - 上游：由 `background/worker.ts` 在收到 `batchMethods` 集合内的顶层命令时调用 `dispatchBatch`。
 * - 下游：通过回调 `request(peer, method, payload)` 扇出到各内容脚本端口，利用 `background/routes.ts`
 *   的拓扑与偏移信息汇总结果、换算跨 frame 视口坐标，并调用 `protocol/wire.ts` 执行全局预算截断。
 */
import type {
  AdviceStrategy,
  CaptureAttestation,
  ResolutionIssue,
  SelectionHint,
} from '../../../contracts/policy'
import type { FingerprintV1 } from '@re-anchor/matcher'
import { address, findFrame, peers, scopeOf, type Peer } from './routes'
import {
  documentPrefix,
  elementLimit,
  shortlist,
  targetLimit,
  type Command,
  type DiscoveredElement,
  type ElementGroup,
  type Payload,
} from '../protocol/wire'

/** 由 `worker.ts` 注入的单文档 RPC 请求函数签名（自带超时与文档卸载失败处理）。 */
type Request = <T>(to: Peer, method: string, payload: Payload) => Promise<T>

/** 单个文档响应 `capture.discover` 返回的局部候选与子 iframe 实时边界。 */
type Discovered = {
  elements: DiscoveredElement[]
  frames: { epoch: string; x: number; y: number }[]
  truncated: boolean
  selection?: SelectionHint
  reference?: SelectionHint
}

/** 单个文档响应 `capture.resolve` 返回的局部核验结果。 */
type Resolved = { picks: ElementGroup[]; unresolved: string[]; issues?: ResolutionIssue[] }

/**
 * 获取与入口顶层文档处于同一标签页且父链完整的全部在线文档。
 *
 * @param from 顶层文档节点
 * @returns 同一标签页内全部有效文档数组
 */
function inTab(from: Peer) {
  return [...peers.values()].filter((peer) => peer.tab === from.tab && scopeOf(peer))
}

/**
 * 根据带文档纪元前缀的元素/层级/证据 ID，反查其唯一所属文档。
 *
 * @param from 顶层文档节点
 * @param id 待定位的文档内编号
 * @returns 唯一匹配的文档节点；过期、不存在或冲突时返回 `undefined`
 */
function owner(from: Peer, id: string) {
  const found = inTab(from).filter((peer) => id.startsWith(documentPrefix(peer.documentEpoch)))
  return found.length === 1 ? found[0] : undefined
}

/**
 * 扇出 `capture.discover` 到当前标签页所有有效文档，逐层累加各祖先 iframe 的实时视口偏移，
 * 将所有子文档坐标统一换算到顶层视口坐标系，再合并执行全局 `shortlist` 预算裁剪。
 *
 * @param from 顶层文档节点
 * @param request 单文档请求回调
 * @param intent 用户意图文本
 * @param explore 是否启用深度探索模式
 * @param layerId 当前草稿的已选层级编号
 * @param referenceId 用户新点选的参照元素编号
 * @returns 合并后的跨文档元素清单、截断标志以及换算好顶层坐标的 `selection`/`reference`
 */
async function discover(
  from: Peer,
  request: Request,
  intent = '',
  explore = false,
  layerId?: string,
  referenceId?: string,
) {
  const documents = inTab(from).sort((a, b) => a.frame - b.frame)
  const selected = typeof layerId === 'string' ? owner(from, layerId) : undefined
  const referenceOwner = typeof referenceId === 'string' ? owner(from, referenceId) : undefined
  const pages = await Promise.all(
    documents.map(async (peer): Promise<Discovered> => {
      try {
        const result = await request<Discovered>(peer, 'capture.discover', {
          intent,
          explore,
          // 仅向持有该编号的文档透传 id / referenceId，避免其他文档无效查找
          ...(peer === selected && { id: layerId }),
          ...(peer === referenceOwner && { referenceId }),
        })
        // 并发请求返回期间若该文档已导航卸载，立即视为失效
        if (!scopeOf(peer)) throw Error('DOCUMENT_GONE')
        return result
      } catch (error) {
        // 顶层文档失败直接向上抛错；子 frame 失败降级为空并标记 truncated，不阻塞其余文档
        if (peer === from) throw error
        return { elements: [], frames: [], truncated: true }
      }
    }),
  )
  // 收集各父文档在本轮显式上报的可见子 iframe 实时边界（隐藏/被屏蔽/inert 的子 frame 不在此表中）
  const views = new Map(
    pages.flatMap((page) => page.frames.map((frame) => [frame.epoch, frame] as const)),
  )
  let selection: SelectionHint | undefined
  let reference: SelectionHint | undefined
  const elements: DiscoveredElement[] = []
  frame: for (const [i, page] of pages.entries()) {
    let x = 0,
      y = 0
    // 沿父链自底向上累加每层 iframe 内容区左上角偏移；任一祖先不可见则整帧跳过，防止暴露隐藏 iframe 内容
    for (let frame = documents[i]; frame.parent; frame = frame.parent) {
      const view = views.get(frame.documentEpoch)
      if (!view) continue frame
      x += view.x
      y += view.y
    }
    for (const { rect } of page.elements) {
      rect.x += Math.round(x)
      rect.y += Math.round(y)
    }
    const offset = (hint: SelectionHint) => ({
      ...hint,
      rect: { ...hint.rect, x: hint.rect.x + Math.round(x), y: hint.rect.y + Math.round(y) },
    })
    if (documents[i] === selected && page.selection) selection = offset(page.selection)
    if (documents[i] === referenceOwner && page.reference) reference = offset(page.reference)
    elements.push(...page.elements)
  }
  return {
    elements: shortlist(elements, intent, selection?.id, reference?.id),
    truncated: elements.length > elementLimit || pages.some((page) => page.truncated),
    ...(selection && { selection }),
    ...(reference && { reference }),
  }
}

/**
 * 将宿主提交的目标分组按元素所属文档拆包后并发下发 `capture.resolve`，
 * 汇总各文档的核验结果，并严格执行“整组原子性”：任一成员失效或跨 frame 残缺时整组拒收。
 *
 * @param from 顶层文档节点
 * @param groups 待解析的目标分组列表
 * @param intent 用户意图文本
 * @param request 单文档请求回调
 * @param selectedLayerId 当前草稿的已选层级编号
 * @param referenceId 用户新点选的参照元素编号
 * @returns 按输入顺序排列的已核验规则列表、未解析组名列表与错误原因详情
 */
async function resolve(
  from: Peer,
  groups: ElementGroup[],
  intent: string,
  request: Request,
  selectedLayerId?: string,
  referenceId?: string,
  strategy?: AdviceStrategy | null,
) {
  if (
    groups.length > targetLimit ||
    groups.reduce((total, group) => total + group.ids.length, 0) > elementLimit
  )
    throw Error('INVALID_SELECTION')
  const destinations = new Map<Peer, Map<ElementGroup, string[]>>()
  const unresolved = new Set<string>()
  const order = new Map<string, number>()
  for (const group of groups) {
    if (!group.ids.length) unresolved.add(group.name)
    for (const id of group.ids) {
      // 同一元素编号不得在同一次解析请求中重复出现，防止生成重叠规则
      if (order.has(id)) throw Error('DUPLICATE_ELEMENT')
      order.set(id, order.size)
      const peer = owner(from, id)
      if (!peer) {
        unresolved.add(group.name)
        continue
      }
      const parts = destinations.get(peer) ?? new Map<ElementGroup, string[]>()
      destinations.set(peer, parts)
      const ids = parts.get(group) ?? []
      ids.push(id)
      parts.set(group, ids)
    }
  }
  // 携带参照编号时，参照文档必须存活且本轮解析目标必须完全落在同一文档内，否则判定参照失效
  if (referenceId) {
    const source = owner(from, referenceId)
    if (!source || destinations.size !== 1 || !destinations.has(source))
      throw Error('STALE_REFERENCE')
  }
  // 跨 frame 拆分或包含缺失 ID 的分组不允许触发局部卡片扩展，防止误把无关元素拼成卡片组。
  const selected =
    typeof selectedLayerId === 'string' &&
    groups.length === 1 &&
    destinations.size === 1 &&
    !unresolved.size
      ? owner(from, selectedLayerId)
      : undefined
  const results = await Promise.all(
    [...destinations].map(([peer, parts]) =>
      request<Resolved>(peer, 'capture.resolve', {
        intent,
        groups: [...parts].map(([group, ids]) => ({ name: group.name, ids })),
        ...(peer === selected && { selectedLayerId }),
        ...(referenceId && { referenceId }),
        ...(strategy && groups.length === 1 && destinations.size === 1 ? { strategy } : {}),
      }),
    ),
  )
  const picks = results.flatMap((result) => result.picks)
  if (picks.length > targetLimit) throw Error('TOO_MANY_TARGETS')
  const accepted = new Set(picks.flatMap((pick) => pick.ids))
  const issues = results.flatMap((result) => result.issues ?? [])
  // 若某一组中存在任何未通过核验的成员，将整组标记为 incomplete 并回滚其已通过的部分成员
  const incomplete = new Set<string>()
  for (const group of groups) {
    if (group.ids.every((id) => accepted.has(id))) continue
    unresolved.add(group.name)
    if (!issues.some((issue) => issue.name === group.name))
      issues.push({ name: group.name, code: 'stale' })
    for (const id of group.ids) incomplete.add(id)
  }
  return {
    picks: picks
      .filter((pick) => !pick.ids.some((id) => incomplete.has(id)))
      .sort((a, b) => order.get(a.ids[0])! - order.get(b.ids[0])!),
    unresolved: [...unresolved],
    ...(issues.length && { issues }),
  }
}

/**
 * 将一组可能分布在多个 frame 的指纹按目标文档分批下发 `matcher.previewGroup`，
 * 对本轮未涉及的文档主动发送 `matcher.clear` 清除残留高亮框，并按原始草稿顺序组装返回证据。
 *
 * @param from 顶层文档节点
 * @param fingerprints 待批量预览的指纹列表
 * @param request 单文档请求回调
 * @returns 与入参顺序一一对应的预览结果数组
 */
async function preview(from: Peer, fingerprints: FingerprintV1[], request: Request) {
  // 每个文档收到一条完整预览命令。回传证据恢复为原始草稿顺序。
  const batches = new Map<Peer, number[]>()
  fingerprints.forEach((fp, i) => {
    const peer = findFrame(from, fp.scope)
    if (!peer) throw Error('ROOT_UNAVAILABLE')
    const indices = batches.get(peer) ?? []
    indices.push(i)
    batches.set(peer, indices)
  })
  const results: unknown[] = []
  await Promise.all(
    inTab(from).map(async (peer) => {
      const indices = batches.get(peer)
      if (!indices) {
        // 本轮预览不再包含该文档的指纹时，立即清理该文档残留的橙色预览框
        peer.port.postMessage({
          ...address(peer),
          kind: 'command',
          method: 'matcher.clear',
          requestId: '',
        })
        return
      }
      const batch = await request<{ results: unknown[] }>(peer, 'matcher.previewGroup', {
        fingerprints: indices.map((i) => fingerprints[i]),
      })
      if (batch.results.length !== indices.length) throw Error('INCOMPLETE_PREVIEW')
      indices.forEach((i, offset) => {
        results[i] = batch.results[offset]
      })
    }),
  )
  return { results }
}

/** 需要经由顶层入口统一协调跨文档路由或聚合的批量命令方法集合。 */
export const batchMethods = new Set([
  'capture.discover',
  'capture.resolve',
  'capture.layer',
  'capture.attested',
  'capture.hint',
  'matcher.previewGroup',
])

/**
 * 批量/按 ID 路由命令的统一分发入口。仅允许从顶层文档发起（`from.frame === 0`）。
 * 对 `capture.attested` 额外完成子 frame 截图与选区矩形到顶层视口坐标的累加换算。
 *
 * @param from 命令路由指向的顶层文档
 * @param command 宿主发来的完整命令对象
 * @param request 单文档请求回调
 * @returns 聚合或转发后的命令执行结果
 */
export async function dispatchBatch(from: Peer, command: Command, request: Request) {
  if (from.frame) throw Error('TOP_FRAME_REQUIRED')
  const { payload = {}, method } = command
  switch (method) {
    case 'capture.discover':
      return discover(
        from,
        request,
        payload.intent,
        payload.explore,
        payload.id,
        payload.referenceId,
      )
    case 'capture.resolve':
      return resolve(
        from,
        payload.groups ?? [],
        payload.intent ?? '',
        request,
        payload.selectedLayerId,
        payload.referenceId,
        payload.strategy,
      )
    case 'capture.hint':
    case 'capture.layer': {
      const peer = owner(from, payload.id ?? '')
      if (!peer) throw Error('STALE_ELEMENT')
      return request(peer, method, payload)
    }
    case 'capture.attested': {
      const peer = owner(from, payload.id ?? '')
      if (!peer) throw Error('STALE_ELEMENT')
      const captured = await request<CaptureAttestation>(peer, method, payload)
      if (!scopeOf(peer)) throw Error('DOCUMENT_GONE')
      if (peer.frame) {
        // 子文档取证快照需统一标注顶层页面 URL，并把 snapshot / selection / alternatives 的矩形偏移累加到顶层视口坐标系
        captured.snapshot.url = from.url.href
        for (let frame = peer; frame.parent && frame.via; frame = frame.parent) {
          const { x, y } = frame.via
          for (const rect of [
            captured.snapshot.rect,
            captured.selection.rect,
            ...(captured.alternatives ?? []).map(({ rect }) => rect),
          ]) {
            if (!rect) continue
            rect.x += Math.round(x)
            rect.y += Math.round(y)
          }
        }
      }
      return captured
    }
    case 'matcher.previewGroup':
      return preview(from, payload.fingerprints ?? [], request)
    default:
      throw Error('UNKNOWN_METHOD')
  }
}
