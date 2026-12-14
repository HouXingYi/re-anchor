import {
  accessibleName,
  compile,
  matchesFeature,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
  type MatchResult,
  type DomRoot,
} from '@re-anchor/matcher'
import { actionKeys, localRoot } from './anchors'
import { isSensitive } from './controls'
import { verifiedVariants, type Candidate, type Sample } from './strategies'

const MAX_ROWS = 1000
const MAX_INSPECTED = 12_500
const writeAction =
  /delete|remove|destroy|erase|purchase|submit|payment|checkout|refund|删除|支付|提交|退款|购买/i

function eligibleForRepair(fp: FingerprintV1, previous: MatchResult) {
  if (fp.target.cardinality === 'many' || previous.decision !== 'mismatch') return false
  return previous.reasonCode === 'TARGET_MISSING' || previous.reasonCode === 'INSUFFICIENT_EVIDENCE'
}

function expectedRows({ units, identity }: FingerprintV1, area: Element | DomRoot) {
  if (!units) return [undefined]
  return Array.from(area.querySelectorAll(units.css)).filter((row) => {
    if (units.must?.some((feature) => !matchesFeature(row, feature, area))) return false
    return !identity || row.getAttribute(identity.key) === identity.expected
  })
}

function unsafeControl(element: Element) {
  if (isSensitive(element) || !visible(element)) return true
  const actions = actionKeys.map((key) => element.getAttribute(key))
  return writeAction.test([accessibleName(element), ...actions].join(' '))
}

// 提案中的 CSS 和新特征不能用来证明自身有效。先仅凭旧证据独立确定原对象。
function discoverTargets(fp: FingerprintV1, previous: MatchResult): Sample[] {
  const { target, region, units, identity } = fp
  const role = target.must.find((feature) => feature.kind === 'role')
  const oldFeatures = [...target.must, ...target.signals]
  const names = oldFeatures.filter((feature) => feature.kind === 'name' || feature.kind === 'text')
  const operations = oldFeatures.filter(
    (feature) => feature.kind === 'attribute' && actionKeys.includes(feature.name),
  )
  if (!role || !names.length) return []

  const root = localRoot(fp.scope)
  const area = region ? root.querySelector(region.css)! : root
  const rows = expectedRows(fp, area)
  if (!rows.length || rows.length > MAX_ROWS) return []
  if (units && previous.verification?.unitCount !== rows.length) return []
  const hasIdentity = !!units?.unitKey && (!!identity || rows.length >= 2)

  let inspected = 0
  const selected: Sample[] = []
  for (const unit of rows) {
    const boundary = unit ?? area
    let chosen: Element | undefined
    for (const element of boundary.querySelectorAll('*')) {
      if (++inspected > MAX_INSPECTED) return []
      if (units && element.closest(units.css) !== unit) continue
      if (!matchesFeature(element, role, boundary)) continue
      if (target.must.some((feature) => !matchesFeature(element, feature, boundary))) continue
      if (target.exclude.some((feature) => matchesFeature(element, feature, area))) continue
      if (!names.every((feature) => matchesFeature(element, feature, boundary))) continue

      // 没有业务键时，同名不足以识别对象。任何一行有多个可能目标都应停止。
      if (!hasIdentity && !operations.some((feature) => matchesFeature(element, feature, boundary)))
        return []
      if (chosen || unsafeControl(element)) return []
      chosen = element
    }
    if (!chosen) return []
    selected.push({ control: chosen, unit })
  }
  return selected
}

export function propose(fp: FingerprintV1, adapter: LocalRootAdapter): { candidates: Candidate[] } {
  const previous = adapter.query(compile(fp), 'verify')
  if (!eligibleForRepair(fp, previous)) return { candidates: [] }
  const samples = discoverTargets(fp, previous)
  if (!samples.length) return { candidates: [] }
  const expected = new Set(samples.map((sample) => sample.control))
  if (
    expected.size !== samples.length ||
    previous.targets.some((ref) => !expected.has(adapter.resolve(ref)!))
  ) {
    return { candidates: [] }
  }
  return { candidates: verifiedVariants(fp, samples, expected, adapter, 'repair') }
}
