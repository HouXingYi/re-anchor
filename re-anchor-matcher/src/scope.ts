import { satisfies, visible } from './dom.js'
import type { Decision, DomRoot, FingerprintV1, NodeRef, VerificationEvidence } from './types.js'

export type Boundary = Element | DomRoot
export type UnitMap = Map<Boundary, string>
type Halt = { decision: Decision; reasonCode?: string }

export function resolveArea(
  root: DomRoot,
  { region, verify }: FingerprintV1,
): { area: Boundary } | Halt {
  let area: Boundary = root
  if (region) {
    const matches = root.querySelectorAll(region.css)
    if (!matches.length) return { decision: 'waiting', reasonCode: 'REGION_PENDING' }
    if (matches.length !== 1) return { decision: 'uncertain', reasonCode: 'AMBIGUOUS_REGION' }
    area = matches[0]
    if (verify.ready === 'regionVisible' && !visible(area)) {
      return { decision: 'waiting', reasonCode: 'REGION_HIDDEN' }
    }
  }

  const doc = root.ownerDocument ?? (root as Document)
  const loading = verify.ready === 'documentReady' && doc.readyState === 'loading'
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
  { units, identity, verify }: FingerprintV1,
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

  for (const row of all) {
    if (units.must?.some((condition) => !satisfies(row, condition, area))) continue
    const key = units.unitKey ? row.getAttribute(units.unitKey) : reference(row).token
    // 即使只检查一次点击，也必须排除当前行的键在其他行重复的情况。
    if (!key?.trim() || keys.has(key))
      return { decision: 'uncertain', reasonCode: 'IDENTITY_UNPROVEN' }
    keys.add(key)
    if (identity && key !== identity.expected) continue
    if (eventTarget && row !== eventRow) continue
    rows.set(row, key)
  }
  evidence.unitCount = rows.size
  if (rows.size) return { rows, complete }

  if (eventTarget) return { decision: 'mismatch', reasonCode: 'OUTSIDE_UNIT' }
  if (complete) {
    const empty = verify.emptyCss && area.querySelector(verify.emptyCss)
    if (identity && (keys.size || empty))
      return { decision: 'mismatch', reasonCode: 'OBJECT_MISSING' }
    if (!identity && empty && visible(empty) && verify.empty === 'requireEvidence')
      return { decision: 'empty' }
  }
  return { decision: 'uncertain', reasonCode: 'COVERAGE_UNPROVEN' }
}
