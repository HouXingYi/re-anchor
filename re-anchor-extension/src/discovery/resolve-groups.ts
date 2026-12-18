/**
 * @file 批量分组解析与全量核验器，将 AI/宿主给出的元素编号分组转换为经 SDK 验证的可执行规则指纹。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts` 在响应 `capture.resolve` 时调用（先尝试 `expandCardGroup`，其余交由 `resolveGroups`）。
 * - 下游：协调卡片组合并（`discovery/card-groups.ts`）、区域定位（`discovery/regions.ts`）、
 *   结构控件定位（`locator/structural-control.ts`）、通用/链接定位（`locator/locator.ts`）与语义/表格条件定位（`locator/semantic.ts`），
 *   对每一个产出候选均通过 `agrees` 逐节点比对 SDK 实际命中集合，任一成员无法验证即整组拒收。
 */
import { createDOMAdapter, roleOf, visible, type LocalRootAdapter } from '@re-anchor/matcher'
import type { ResolutionIssue } from '../../../contracts/policy'
import { iconPath, isPageSurface, isSensitive } from './controls'
import { elementName } from './discovery'
import {
  captureCards,
  combineCards,
  firstCards,
  sharedCardSlot,
  type CardGroup,
} from './card-groups'
import { navigationSelector } from './landmarks'
import { linkShape, samePublicDestination } from './links'
import { headingSelector } from './headings'
import { generate } from '../locator/locator'
import { pickArea } from './regions'
import { semanticCandidate, tableSelection } from '../locator/semantic'
import { structuralControl } from '../locator/structural-control'
import { agrees, type Candidate } from '../locator/strategies'
import { targetLimit, type ElementGroup } from '../protocol/wire'

/** 单条已反查出真实 DOM 节点的选择项。 */
type Selection = { id: string; node: Element }

/** 链接元素选择器。 */
const link = 'a[href],[role=link]'

/** 识别用户意图明确要求“扩大到整张卡片/包含封面和标题”的正向正则。 */
const expandScope =
  /扩大|扩展|拓宽|整(?:张|个)?(?:视频|推荐)?卡(?:片)?|(?:包含|包括|加上|连同)[^，。；]{0,16}(?:封面|标题)|\b(?:expand|enlarge|extend|whole card|entire card)\b/i

/** 识别用户意图明确包含排除/限定条件（如“只要封面”“不要包含标题”“保留分享按钮”）的反向正则。 */
const limitScope =
  /(?:只|仅)(?:要|需|选|屏蔽|挡|保留|包括|包含)?(?:封面|图片|图像|标题)|不要|不含|不包括|不包含|别(?:遮|挡|屏蔽)|跳过|排除|保留|\b(?:only|just)\s+(?:the\s+)?(?:cover|title|image)\b|\b(?:exclude|without|keep|don.t include|do not include)\b/i

/** 从节点解析其代表的内容链接（直接链接或仅含单个可见链接的标题元素）。 */
function contentLink(node: Element) {
  const anchor = node.closest('a[href]')
  if (anchor) return anchor
  if (!node.matches(headingSelector)) return
  const links = Array.from(node.querySelectorAll('a[href]')).filter(visible)
  if (links.length === 1) return links[0]
}

/**
 * 判断本轮单组双 ID 解析是否满足“围绕当前已选封面/标题扩大为整张已验证卡片”的条件：
 * - 必须恰好给出 2 个互异 ID、未指定“前 N”、用户意图含扩大表述且不含排除表述；
 * - 其中之一必须是当前草稿锚点（`current`），且两者必须是一图一文（`visual` 相反）并指向同一公开地址；
 * - 全部相关节点必须落入同一个已验证且可用的大图相邻卡位（`sharedCardSlot`）。
 *
 * @param group 单组解析请求
 * @param intent 用户自然语言意图
 * @param current 当前草稿已选层级的存活 DOM 节点
 * @param nodes 本轮已通过反复用校验的 ID -> Element 映射
 * @param adapter 本地 DOM 匹配适配器
 * @param blocked 屏蔽状态判断谓词
 * @returns 合并为整张卡片后的核验结果；不满足严苛条件时返回 `undefined` 交回常规分组解析
 */
export function expandCardGroup(
  group: ElementGroup,
  intent: string,
  current: Element,
  nodes: Map<string, Element>,
  adapter: LocalRootAdapter,
  blocked: (node: Element) => boolean,
) {
  if (
    group.ids.length !== 2 ||
    new Set(group.ids).size !== 2 ||
    requestedPrefix(intent) !== undefined
  )
    return
  if (!expandScope.test(intent) || limitScope.test(intent)) return
  const [left, right] = group.ids.map((id) => nodes.get(id))
  if (!left || !right || left === right) return
  if ([left, right].some((node) => isPageSurface(node) || isSensitive(node) || blocked(node)))
    return
  const anchorLink = contentLink(current)
  const first = contentLink(left)
  const second = contentLink(right)
  if (!anchorLink || !first || !second || first === second) return
  if (anchorLink !== first && anchorLink !== second) return
  // 必须一边是封面媒体链接、一边是文字标题链接，且剥离埋点参数后指向同一内容 URL
  if (linkShape(first).visual === linkShape(second).visual || !samePublicDestination(first, second))
    return
  const slot = sharedCardSlot([current, left, right, first, second], blocked)
  if (!slot) return
  try {
    const name = slot.group.fingerprint.intent
    const pick = { ...captureCards(slot.group, name, adapter, blocked), ids: group.ids }
    return { card: slot.card, pick: { ...pick, layout: slot.group } }
  } catch (error) {
    if (error instanceof Error && ['STALE_ELEMENT', 'UNVERIFIED'].includes(error.message)) return
    throw error
  }
}

/** 将内部异常消息映射为跨包契约定义的标准 `ResolutionIssue.code`。 */
function issueCode(error: unknown): ResolutionIssue['code'] {
  switch (error instanceof Error && error.message) {
    case 'STALE_ELEMENT':
      return 'stale'
    case 'SENSITIVE_CONTROL':
      return 'sensitive'
    case 'OBSCURED_TARGET':
      return 'surface'
    case 'TOO_MANY_TARGETS':
      return 'limit'
    default:
      return 'unverified'
  }
}

/**
 * 将一个混合选区按“所属行组/导航根 + 控件角色 + 操作名称/链接形态/SVG 图标路径”拆分为同构子组：
 * - 不同独立操作（如“点赞”和“投币”）拆成独立规则，便于用户后续单独编辑；
 * - 同一表格或导航内反复出现的同类操作（如每行的“编辑”按钮）合并为一条动态规则。
 *
 * @param selection 一组已反查出真实节点的选择项
 * @returns 按同构操作划分后的子组数组
 */
function split(selection: Selection[]) {
  const roots = new Map<Node, Map<string, Selection[]>>()
  const groups: Selection[][] = []
  for (const item of selection) {
    const el = item.node
    const isLink = el.matches(link)
    const root =
      el.closest('tbody,[role=rowgroup]') ??
      (isLink ? el.closest(navigationSelector + ',header,footer,aside,ul,ol') : null) ??
      el.getRootNode()
    const byOperation = roots.get(root) ?? new Map<string, Selection[]>()
    roots.set(root, byOperation)
    const path = el.querySelector('svg path[d]')
    const name = isLink
      ? linkShape(el, root instanceof Element ? root : undefined).family
      : elementName(el) || (path && iconPath(path))
    const key = JSON.stringify([roleOf(el), name])
    if (!byOperation.has(key)) {
      const items: Selection[] = []
      byOperation.set(key, items)
      groups.push(items)
    }
    byOperation.get(key)!.push(item)
  }
  return groups
}

/**
 * 从用户意图中解析显式的“前 N 项 / 最前面的 N 条 / 首 N 个 / first N / top N”数量要求（支持阿拉伯数字与中文数字 1~99）。
 * 使用负向后行断言排除“当前”“目前”“之前”“以前”中的“前”字干扰；
 * 仅在用户明确要求从头计数且本轮给出的节点集合严格等于前 N 项时才启用 `target.take`。
 *
 * @param intent 用户意图文本
 * @returns 解析出的正整数（或非法中文数返回 0）；未提及前缀数量时返回 `undefined`
 */
// 只有用户明确要求从头计数，且本轮编号逐项等于该前缀，才启用动态前 N 项。
function requestedPrefix(intent: string) {
  const token = intent
    .normalize('NFKC')
    .match(
      /(?:(?<![当目之以])前(?:面)?(?:的)?|最前面(?:的)?|首|\b(?:first|top)\b)\s*(\d+|[一二两三四五六七八九十]+)/i,
    )?.[1]
  if (!token) return
  if (/^\d+$/.test(token)) return Number(token)
  const number = (text: string) => '零一二三四五六七八九'.indexOf(text.replace('两', '二'))
  if (!token.includes('十')) return number(token)
  const [tens, units, rest] = token.split('十')
  if (rest !== undefined) return 0
  return (tens ? number(tens) : 1) * 10 + (units ? number(units) : 0)
}

/**
 * 为单个同构子组生成并逐节点核验候选指纹：
 * - 单选稳定结构控件（页面主标题、唯一自定义按钮）优先走 `structuralControl`；
 * - 否则依次整合区域/通用原生候选（`pickArea` / `generate`）与语义/表格条件候选（`semanticCandidate`）；
 * - 若用户明确指定“前 N”或“每行”，严格核对数量、基数（`onePerUnit`）与前缀匹配；
 * - 任何候选都必须通过 `agrees(candidate, adapter, expected)` 才被接纳。
 *
 * @param selection 同构元素子组
 * @param name 目标展示名称
 * @param intent 用户自然语言意图
 * @param adapter 本地 DOM 匹配适配器
 * @returns 核验通过的单条规则结果；无一候选与期望节点集合完全一致时返回 `undefined`
 */
function resolve(selection: Selection[], name: string, intent: string, adapter: LocalRootAdapter) {
  const elements = selection.map(({ node }) => node)
  const [first] = elements
  const expected = new Set(elements)
  const stable = elements.length === 1 && structuralControl(first)
  const native = stable
    ? { candidates: [stable] }
    : (pickArea(first, adapter, true) ?? generate(first))
  const candidates: Candidate[] = []
  const take = requestedPrefix(intent)
  if (take !== undefined && (take !== expected.size || take < 1 || take > 32)) return
  const everyRow = /每(?:一)?行|整列|(?:全部|所有)的?行|\b(?:each|every|all)\s+rows?\b/i.test(
    intent,
  )
  const row = tableSelection(elements, intent, everyRow || !!take, take)
  for (const choice of native.candidates) {
    const fp = choice.fingerprint
    if (everyRow && fp.target.cardinality !== 'onePerUnit') continue
    let candidate: Candidate = { ...choice, count: elements.length }
    if (take) {
      if (!fp.region || fp.identity || fp.target.cardinality === 'one') continue
      candidate = {
        ...candidate,
        name: '前 ' + take + ' 项',
        explanation: '只匹配所属区域按顺序出现的前 ' + take + ' 项。',
        fingerprint: { ...fp, target: { ...fp.target, take } },
      }
    }
    // 严格遵守实际命中集合与预期节点集合一一相等，禁止任何越权扩大范围
    if (agrees(candidate, adapter, expected)) candidates.push(candidate)
  }
  const extra =
    !stable &&
    !('clarification' in native) &&
    semanticCandidate(elements, intent, adapter, take, row)
  if (extra && (!everyRow || extra.fingerprint.target.cardinality === 'onePerUnit')) {
    // 匹配当前全部行仍可能是条件筛选的巧合。明确的行条件优先于无条件的原生方案。
    if (
      extra.fingerprint.condition ||
      (!candidates[0]?.fingerprint.identity &&
        (extra.fingerprint.region || first.hasAttribute('title')))
    )
      candidates.unshift(extra)
    else candidates.push(extra)
  }
  if (!candidates.length) return
  for (const candidate of candidates) candidate.fingerprint.intent = name
  return {
    name,
    ids: selection.map(({ id }) => id),
    intent: name,
    fingerprint: candidates[0].fingerprint,
    candidates,
    summary: '已在当前页面逐项核对 ' + elements.length + ' 个元素。',
  }
}

/**
 * 批量解析并核验一组常规元素/卡片组目标：
 * - 卡片组编号走 `combineCards` + `firstCards`（若指定前 N）+ `captureCards`，禁止与普通控件混编；
 * - 普通元素先经可见性/敏感性/整页表面校验，再按 `split` 拆分同构子组逐一核验；
 * - 异构同名链接组无共同动态方案时，仅当逐个单项都能核验成功且不超 `targetLimit` 才接受整组；
 * - 任一分组内有成员无法验证时整组失败并记录精确的 `ResolutionIssue`，绝不悄悄退化为较窄规则。
 *
 * @param groups 待解析的目标分组列表
 * @param intent 用户意图文本
 * @param nodes 已反查出的 ID -> Element 映射
 * @param adapter 本地 DOM 匹配适配器
 * @param layouts 已反查出的 ID -> CardGroup 映射
 * @param blocked 屏蔽状态判断谓词
 * @returns 已核验规则数组 `picks`、未解析组名 `unresolved` 与结构化问题 `issues`
 */
export function resolveGroups(
  groups: ElementGroup[],
  intent: string,
  nodes: Map<string, Element>,
  adapter: LocalRootAdapter = createDOMAdapter(document),
  layouts: Map<string, CardGroup> = new Map(),
  blocked: (node: Element) => boolean = () => false,
) {
  const picks: (NonNullable<ReturnType<typeof resolve>> & { layout?: CardGroup })[] = []
  const unresolved: string[] = []
  const issues: ResolutionIssue[] = []
  for (const group of groups) {
    try {
      const name = group.name.trim().slice(0, 120) || '目标'
      if (!group.ids.length || new Set(group.ids).size !== group.ids.length)
        throw Error('INVALID_SELECTION')
      if (group.ids.some((id) => layouts.has(id))) {
        if (!group.ids.every((id) => layouts.has(id))) throw Error('UNVERIFIED')
        if (picks.length >= targetLimit) throw Error('TOO_MANY_TARGETS')
        const layout = combineCards(
          group.ids.map((id) => layouts.get(id)!),
          name,
          blocked,
        )
        const count = requestedPrefix(intent)
        if (count !== undefined && !firstCards(layout, count)) throw Error('UNVERIFIED')
        picks.push({ ...captureCards(layout, name, adapter, blocked), ids: group.ids, layout })
        continue
      }
      const selected = group.ids.map((id) => {
        const node = nodes.get(id)
        if (!node || !visible(node)) throw Error('STALE_ELEMENT')
        if (isSensitive(node)) throw Error('SENSITIVE_CONTROL')
        if (isPageSurface(node)) throw Error('OBSCURED_TARGET')
        return { id, node }
      })
      const parts = split(selected)
      if (requestedPrefix(intent) !== undefined && parts.length !== 1) throw Error('UNVERIFIED')
      if (parts.length + picks.length > targetLimit) throw Error('TOO_MANY_TARGETS')
      const verified: typeof picks = []
      for (const part of parts) {
        const label = elementName(part[0].node)
        const title = parts.length > 1 && label ? label : name
        const pick = resolve(part, title, intent, adapter)
        if (pick) {
          verified.push(pick)
          continue
        }
        // 同类链接优先保留动态规则。没有共同方案时，只有逐个都核实成功才接受整组。
        if (
          requestedPrefix(intent) !== undefined ||
          part.length < 2 ||
          !part.every(({ node }) => node.matches(link))
        )
          throw Error('UNVERIFIED')
        if (picks.length + verified.length + part.length > targetLimit)
          throw Error('TOO_MANY_TARGETS')
        for (const item of part) {
          const single = resolve([item], elementName(item.node) || name, intent, adapter)
          if (!single) throw Error('UNVERIFIED')
          verified.push(single)
        }
      }
      if (picks.length + verified.length > targetLimit) throw Error('TOO_MANY_TARGETS')
      picks.push(...verified)
    } catch (error) {
      // 整组中的任一项无法验证，都不能悄悄变成较窄的规则。
      unresolved.push(group.name)
      issues.push({ name: group.name, code: issueCode(error) })
    }
  }
  return { picks, unresolved, ...(issues.length ? { issues } : {}) }
}
