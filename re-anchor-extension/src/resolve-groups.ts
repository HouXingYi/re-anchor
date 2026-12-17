import { createDOMAdapter, roleOf, visible, type LocalRootAdapter } from '@re-anchor/matcher'
import type { ResolutionIssue } from '../../contracts/policy'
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
import { generate } from './locator'
import { pickArea } from './regions'
import { semanticCandidate, tableSelection } from './semantic'
import { structuralControl } from './structural-control'
import { agrees, type Candidate } from './strategies'
import { targetLimit, type ElementGroup } from './wire'

type Selection = { id: string; node: Element }
const link = 'a[href],[role=link]'

const expandScope =
  /扩大|扩展|拓宽|整(?:张|个)?(?:视频|推荐)?卡(?:片)?|(?:包含|包括|加上|连同)[^，。；]{0,16}(?:封面|标题)|\b(?:expand|enlarge|extend|whole card|entire card)\b/i
const limitScope =
  /(?:只|仅)(?:要|需|选|屏蔽|挡|保留|包括|包含)?(?:封面|图片|图像|标题)|不要|不含|不包括|不包含|别(?:遮|挡|屏蔽)|跳过|排除|保留|\b(?:only|just)\s+(?:the\s+)?(?:cover|title|image)\b|\b(?:exclude|without|keep|don.t include|do not include)\b/i

function contentLink(node: Element) {
  const anchor = node.closest('a[href]')
  if (anchor) return anchor
  if (!node.matches(headingSelector)) return
  const links = Array.from(node.querySelectorAll('a[href]')).filter(visible)
  if (links.length === 1) return links[0]
}

/** The active anchor and each proposed child must belong to one verified card. */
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

/** 地址范围相同的独立操作仍要能单独编辑。整列的重复按钮保留为一条动态规则。 */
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
    const name = isLink ? linkShape(el).family : elementName(el) || (path && iconPath(path))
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

// 只有用户明确要求从头计数，且本轮编号逐项等于该前缀，才启用动态前 N 项。
function requestedPrefix(intent: string) {
  const token = intent
    .normalize('NFKC')
    .match(
      /(?:(?<![当目之以])前(?:面)?|首|\b(?:first|top)\b)\s*(\d+|[一二两三四五六七八九十]+)/i,
    )?.[1]
  if (!token) return
  if (/^\d+$/.test(token)) return Number(token)
  const number = (text: string) => '零一二三四五六七八九'.indexOf(text.replace('两', '二'))
  if (!token.includes('十')) return number(token)
  const [tens, units, rest] = token.split('十')
  if (rest !== undefined) return 0
  return (tens ? number(tens) : 1) * 10 + (units ? number(units) : 0)
}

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
