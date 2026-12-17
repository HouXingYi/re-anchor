import { normalized, rendered, satisfies, visible } from './dom.js'
import { conditionMatches } from './selection.js'
import type { Decision, DomRoot, FingerprintV1, NodeRef, VerificationEvidence } from './types.js'

export type Boundary = Element | DomRoot
export type UnitMap = Map<Boundary, string>
type Halt = { decision: Decision; reasonCode?: string }

/** 查询、事件拦截和静态现场复用同一规则。标题仅在各自模块的指定位置比较，
 * 不依赖模块顺序，也不能用其他卡片正文中的同名文字补足证据。 */
export function resolveRegion(
  root: DomRoot,
  region: NonNullable<FingerprintV1['region']>,
): { area: Element } | Halt {
  const matches = root.querySelectorAll(region.css)
  const { heading } = region
  const missing: Halt = { decision: 'waiting', reasonCode: 'REGION_PENDING' }
  const ambiguous: Halt = { decision: 'uncertain', reasonCode: 'AMBIGUOUS_REGION' }
  if (!matches.length) return missing
  if (!heading) return matches.length === 1 ? { area: matches[0] } : ambiguous
  const expected = normalized(heading.equals)
  let area: Element | undefined
  for (const candidate of matches) {
    if (!rendered(candidate)) continue
    const titles = [...candidate.querySelectorAll(heading.css)].filter(visible)
    if (!titles.some((title) => normalized(title.textContent || '') === expected)) continue
    if (area || titles.length !== 1) return ambiguous
    area = candidate
  }
  return area ? { area } : missing
}

export function resolveArea(
  root: DomRoot,
  { region, verify }: FingerprintV1,
  live = false,
  qualifiedPopup?: Element,
): { area: Boundary } | Halt {
  let area: Boundary = root
  if (region) {
    const selected = qualifiedPopup ? { area: qualifiedPopup } : resolveRegion(root, region)
    if ('decision' in selected) return selected
    area = selected.area
    if (verify.ready === 'regionVisible' && !rendered(area)) {
      return { decision: 'waiting', reasonCode: 'REGION_HIDDEN' }
    }
  }

  const doc = root.ownerDocument ?? (root as Document)
  // 实时防护可先于 DOMContentLoaded 生效，确认预览仍等待完整文档。
  const loading = !live && verify.ready === 'documentReady' && doc.readyState === 'loading'
  const missingMarker = verify.readyCss && !root.querySelector(verify.readyCss)
  const busy =
    (area.nodeType === 1 && (area as Element).closest('[aria-busy="true"]')) ||
    area.querySelector('[aria-busy="true"]')
  if (loading || missingMarker || busy) return { decision: 'waiting', reasonCode: 'NOT_READY' }
  return { area }
}

// 先确定应覆盖的行。若用按钮反推行数，按钮消失时会把漏选误判为合法空集。
export function resolveUnits(
  area: Boundary,
  { units, identity, verify, position, mode, condition, target }: FingerprintV1,
  evidence: VerificationEvidence,
  reference: (node: Element) => NodeRef,
  eventTarget?: Element,
): { rows: UnitMap; complete: boolean } | Halt {
  const rows: UnitMap = new Map()
  if (!units) {
    rows.set(area, '')
    return { rows, complete: true }
  }

  const keys = new Set<string>()
  const all = area.querySelectorAll(units.css)
  const eventRow = eventTarget?.closest(units.css)
  const expected = Number((area as Element).getAttribute?.('aria-rowcount'))
  const complete = !(expected < 0 || expected > all.length)

  let rowIndex = 0
  for (const row of all) {
    if (units.must?.some((condition) => !satisfies(row, condition, area))) continue
    const key = units.unitKey ? row.getAttribute(units.unitKey) : reference(row).token
    // 即使只检查一次点击，也必须排除当前行的键在其他行重复的情况。
    if (!key?.trim() || keys.has(key))
      return { decision: 'uncertain', reasonCode: 'IDENTITY_UNPROVEN' }
    keys.add(key)
    rowIndex++
    if (target.take !== undefined && rowIndex > target.take) continue
    if (mode === 'position' && rowIndex !== position) continue
    if (mode === 'condition' && !conditionMatches(row, condition!)) continue
    if (identity && key !== identity.expected) continue
    if (eventTarget && row !== eventRow) continue
    rows.set(row, key)
  }
  evidence.unitCount = rows.size
  if (rows.size) return { rows, complete }

  if (eventTarget) return { decision: 'mismatch', reasonCode: 'OUTSIDE_UNIT' }
  if (mode === 'condition' && all.length > 0)
    return { decision: 'empty', reasonCode: 'NO_ELIGIBLE_ITEMS' }
  if (complete) {
    const empty = verify.emptyCss && area.querySelector(verify.emptyCss)
    if (identity && (keys.size || empty))
      return { decision: 'mismatch', reasonCode: 'OBJECT_MISSING' }
    if (!identity && empty && visible(empty) && verify.empty === 'requireEvidence')
      return { decision: 'empty' }
  }
  return { decision: 'uncertain', reasonCode: 'COVERAGE_UNPROVEN' }
}
