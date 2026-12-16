import { createDOMAdapter, roleOf, visible, type LocalRootAdapter } from '@re-anchor/matcher'
import type { ResolutionIssue } from '../../contracts/policy'
import { iconPath, isPageSurface, isSensitive } from './controls'
import { elementName } from './discovery'
import { resolveCards, type CardGroup } from './card-groups'
import { navigationSelector } from './landmarks'
import { linkShape } from './links'
import { generate } from './locator'
import { suggestAppearance } from './opportunity'
import { pickArea } from './regions'
import { semanticCandidate } from './semantic'
import { structuralControl } from './structural-control'
import { agrees, type Candidate } from './strategies'
import { targetLimit, type ElementGroup } from './wire'

type Selection = { id: string; node: Element }
const link = 'a[href],[role=link]'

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

function resolve(selection: Selection[], name: string, intent: string, adapter: LocalRootAdapter) {
  const elements = selection.map(({ node }) => node)
  const [first] = elements
  const expected = new Set(elements)
  const stable = elements.length === 1 && structuralControl(first)
  const native = stable
    ? { candidates: [stable] }
    : (pickArea(first, adapter, true) ?? generate(first))
  const candidates: Candidate[] = native.candidates
    .filter((c) => agrees(c, adapter, expected))
    .map((c) => ({ ...c, count: elements.length }))
  const extra =
    !stable && !('clarification' in native) && semanticCandidate(elements, intent, adapter)
  if (extra) {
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
    appearance: suggestAppearance(first),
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
  const picks: NonNullable<ReturnType<typeof resolve>>[] = []
  const unresolved: string[] = []
  const issues: ResolutionIssue[] = []
  for (const group of groups) {
    try {
      const name = group.name.trim().slice(0, 120) || '目标'
      const layout = group.ids.length === 1 && layouts.get(group.ids[0])
      if (layout) {
        if (picks.length >= targetLimit) throw Error('TOO_MANY_TARGETS')
        picks.push(resolveCards(layout, group.ids[0], name, adapter, blocked))
        continue
      }
      const selected = group.ids.map((id) => {
        const node = nodes.get(id)
        if (!node || !visible(node)) throw Error('STALE_ELEMENT')
        if (isSensitive(node)) throw Error('SENSITIVE_CONTROL')
        if (isPageSurface(node)) throw Error('OBSCURED_TARGET')
        return { id, node }
      })
      if (!selected.length || new Set(group.ids).size !== selected.length)
        throw Error('INVALID_SELECTION')
      const parts = split(selected)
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
        if (part.length < 2 || !part.every(({ node }) => node.matches(link)))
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
