import { createDOMAdapter, roleOf, visible, type LocalRootAdapter } from '@re-anchor/matcher'
import { iconPath, isPageSurface, isSensitive } from './controls'
import { elementName } from './discovery'
import { generate } from './locator'
import { suggestAppearance } from './opportunity'
import { pickArea } from './regions'
import { semanticCandidate } from './semantic'
import { agrees, type Candidate } from './strategies'
import { targetLimit, type ElementGroup } from './wire'

type Selection = { id: string; node: Element }

/** 地址范围相同的独立操作仍要能单独编辑。整列的重复按钮保留为一条动态规则。 */
function split(selection: Selection[]) {
  const roots = new Map<Node, Map<string, Selection[]>>()
  const groups: Selection[][] = []
  for (const item of selection) {
    const el = item.node
    const root = el.closest('tbody,[role=rowgroup]') ?? el.getRootNode()
    const byOperation = roots.get(root) ?? new Map<string, Selection[]>()
    roots.set(root, byOperation)
    const path = el.querySelector('svg path[d]')
    const name = el.matches('a[href],[role=link]')
      ? 'link'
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

function resolve(selection: Selection[], name: string, intent: string, adapter: LocalRootAdapter) {
  const elements = selection.map(({ node }) => node)
  const [first] = elements
  const expected = new Set(elements)
  const native = pickArea(first, adapter) ?? generate(first)
  const candidates: Candidate[] = native.candidates
    .filter((c) => agrees(c, adapter, expected))
    .map((c) => ({ ...c, count: elements.length }))
  const extra = !('clarification' in native) && semanticCandidate(elements, intent, adapter)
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
) {
  const picks: NonNullable<ReturnType<typeof resolve>>[] = []
  const unresolved: string[] = []
  for (const group of groups) {
    try {
      const name = group.name.trim().slice(0, 120) || '目标'
      const selected = group.ids.map((id) => {
        const node = nodes.get(id)
        if (!node || !visible(node) || isSensitive(node) || isPageSurface(node))
          throw Error('STALE_ELEMENT')
        return { id, node }
      })
      if (!selected.length || new Set(group.ids).size !== selected.length)
        throw Error('INVALID_SELECTION')
      const parts = split(selected)
      if (parts.length + picks.length > targetLimit) throw Error('TOO_MANY_TARGETS')
      const verified = parts.map((part) => {
        const label = elementName(part[0].node)
        const title = parts.length > 1 && label ? label : name
        const pick = resolve(part, title, intent, adapter)
        if (!pick) throw Error('UNVERIFIED')
        return pick
      })
      picks.push(...verified)
    } catch {
      // 整组中的任一项无法验证，都不能悄悄变成较窄的规则。
      unresolved.push(group.name)
    }
  }
  return { picks, unresolved }
}
