import { createCandidateMatcher } from './dom.js'
import { rank, type Rank } from './scoring.js'
import type { Boundary, UnitMap } from './scope.js'
import type { FingerprintV1, VerificationEvidence } from './types.js'

export function querySelectors(root: Boundary, selectors: string[]) {
  const found = new Set<Element>()
  for (const css of selectors) {
    for (const element of root.querySelectorAll(css)) found.add(element)
  }
  return found
}

function fallbackSelector(target: FingerprintV1['target']) {
  // 必须由候选本身满足的选择器可先行收窄搜索。大型链接列表无需逐个遍历
  // 页面上的所有链接才知道它们无法满足同一个硬约束。
  const self = target.must.find((rule) => rule.kind === 'self')
  if (self?.kind === 'self' && !self.css.includes(':scope')) return self.css
  const role = target.must.find((rule) => rule.kind === 'role')
  // 这里仅缩小候选范围。原生语义和多值 role 的最终判断统一由 getRole 处理。
  if (role?.kind === 'role' && role.equals === 'button')
    return 'button,input,summary,[role~="button"]'
  if (role?.kind === 'role' && role.equals === 'link') return 'a,area,[role~="link"]'
  return '*'
}

// 每次查询只建一次行索引和搜索预算。事件捕获与增量观察按需读取行内 CSS，
// 完整预览则保留整份原始命中，便于说明有多少元素在区域或目标行之外。
export function candidateSearch(
  { target, units }: FingerprintV1,
  area: Boundary,
  rows: UnitMap,
  raw: Set<Element> | undefined,
  evidence: VerificationEvidence,
  budget: number,
) {
  const direct = new Map<Boundary, Element[]>()
  const satisfies = createCandidateMatcher()
  const fallback = fallbackSelector(target)
  const rowOf = (el: Element) => (units ? el.closest(units.css) : area)

  function exclude(reason: string) {
    const found = evidence.excluded.find((entry) => entry.reason === reason)
    if (found) found.count++
    else evidence.excluded.push({ reason, count: 1 })
  }

  for (const el of raw ?? []) {
    if (!area.contains(el)) {
      exclude('outsideRegion')
      continue
    }
    const row = rowOf(el)
    if (!row || !rows.has(row)) {
      exclude('outsideUnit')
      continue
    }
    const bucket = direct.get(row)
    if (bucket) bucket.push(el)
    else direct.set(row, [el])
  }

  return function rankRow(boundary: Boundary): Rank<Element>[] | undefined {
    const ranked: Rank<Element>[] = []
    const seen = new Set<Element>()
    function consider(el: Element, isDirect: boolean) {
      if (seen.has(el) || rowOf(el) !== boundary) return
      seen.add(el)
      if (target.exclude.some((rule) => satisfies(el, rule, area))) {
        if (isDirect) exclude('excluded')
        return
      }
      if (target.must.some((rule) => !satisfies(el, rule, boundary))) {
        if (isDirect) exclude('requiredCondition')
        return
      }
      ranked.push(rank(el, isDirect, target.signals, (signal) => satisfies(el, signal, boundary)))
    }

    if (raw) {
      for (const el of direct.get(boundary) ?? []) consider(el, true)
    } else {
      for (const css of target.css) {
        // querySelectorAll 不包含查询根。整块模块既是区域又是目标，事件路径
        // 也须检查该节点本身，才能与全量预览对同一后代点击作出一致判断。
        if (
          !units &&
          boundary.nodeType === 1 &&
          !css.includes(':scope') &&
          (boundary as Element).matches(css)
        )
          consider(boundary as Element, true)
        for (const el of boundary.querySelectorAll(css)) consider(el, true)
      }
    }

    // 即使直接 CSS 命中唯一，也要检查行内竞争者，以免忽略近似并列。
    if (target.signals.length && target.cardinality !== 'many' && !target.popup) {
      for (const candidate of boundary.querySelectorAll(fallback)) {
        if (--budget < 0) return undefined
        consider(candidate, false)
      }
    }
    return ranked
  }
}
