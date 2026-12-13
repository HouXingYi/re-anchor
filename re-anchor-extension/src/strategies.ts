import {
  accessibleName, compile, matchesFeature, visible,
  type DomRoot, type FingerprintV1, type LocalRootAdapter, type Signal,
} from '@re-anchor/matcher'
import { localRoot } from './actions'
import { actionKeys, attr, isSensitive, safeAttr, safeText, simpleClass } from './locator'

type Candidate = { name: string; explanation: string; fingerprint: FingerprintV1 }
type Sample = { control: Element; unit?: Element }
const limit = 6
const writeAction = /delete|remove|destroy|erase|purchase|submit|payment|checkout|refund|删除|支付|提交|退款|购买/i

/** Only CSS and the soft scoring vector may change. Keep the original scope,
 * key binding, required conditions, exclusions, intent and coverage verbatim. */
function variants(base: FingerprintV1, sample: Sample[], repair: boolean) {
  const candidates: Candidate[] = []
  const { control, unit } = sample[0]
  const label = safeText(accessibleName(control))
  if (!label || label.includes('[脱敏]') || !sample.every(s => accessibleName(s.control) === label)) return candidates
  const name: Signal = { kind: 'name', equals: label, weight: 4 }
  const tag: Signal = { kind: 'tag', equals: control.localName, weight: 2 }
  const rowClass = unit && simpleClass(unit)
  const ancestor: Signal | undefined = rowClass && sample.every(s => s.unit?.classList.contains(rowClass))
    ? { kind: 'ancestor', css: '.' + CSS.escape(rowClass), weight: 3 } : undefined
  const cls = simpleClass(control)
  const sharedClass = cls && sample.every(s => s.control.classList.contains(cls)) ? '.' + CSS.escape(cls) : undefined
  const key = actionKeys.find(k => {
    const value = control.getAttribute(k) || ''
    return safeAttr(value) && safeText(value) === value && sample.every(s => s.control.getAttribute(k) === value)
  })
  const attribute: Signal | undefined = key
    ? { kind: 'attribute', name: key, equals: control.getAttribute(key)!, weight: 3 } : undefined
  const add = (name: string, explanation: string, css: string, signals: Signal[]) => {
    const fingerprint = structuredClone(base)
    fingerprint.target.css = [css]
    fingerprint.target.signals = signals
    if (JSON.stringify(fingerprint.target) === JSON.stringify(base.target)) return
    candidates.push({ name, explanation, fingerprint })
  }
  if (repair && sharedClass && attribute && ancestor) {
    add('当前样式与行上下文', '新样式只用作入口，同时核对名称、操作属性和所属行。', sharedClass, [name, attribute, ancestor])
  }
  if (attribute) {
    add('稳定操作属性', '不依赖按钮和行的样式名。核对操作属性、角色和名称。', attr(attribute.name, attribute.equals), [name, attribute, tag])
  }
  if (ancestor && unit) {
    const selector = CSS.escape(unit.localName) + ancestor.css + ' ' + CSS.escape(control.localName)
    // A changed operation marker must still defeat the local strategy.
    const signals = attribute ? [name, ancestor, attribute, tag] : [name, ancestor, tag]
    add('行内角色与名称', '从行容器和标签进入，按控件名称和行结构消歧，保留操作属性检查。', selector, signals)
  }
  return candidates
}

function agrees(candidate: Candidate, adapter: LocalRootAdapter, expected: Set<Element>) {
  const match = adapter.query(compile(candidate.fingerprint), 'verify')
  return match.decision === 'matched' && match.source === 'direct' && match.targets.length === expected.size &&
    match.targets.every(ref => expected.has(adapter.resolve(ref)!))
}

/** Offer different local strategies for the exact same clicked element(s).
 * The order of the existing one/onePerUnit candidates is preserved. */
export function enrich(candidates: Candidate[], clicked: Element, adapter: LocalRootAdapter) {
  const bases: Candidate[] = [], extra: Candidate[] = []
  for (const base of candidates) {
    const fp = base.fingerprint
    const match = adapter.query(compile(fp), 'verify')
    const controls = match.targets.map(ref => adapter.resolve(ref)).filter((n): n is Element => !!n)
    if (match.decision !== 'matched' || !controls.includes(clicked)) continue
    bases.push(base)
    const expected = new Set(controls)
    const sample = controls.slice(0, 8).map(control => ({
      control, unit: fp.units ? control.closest(fp.units.css) ?? undefined : undefined
    }))
    for (const alternative of variants(fp, sample, false)) {
      if (agrees(alternative, adapter, expected)) extra.push(alternative)
    }
  }
  return [...bases, ...extra].slice(0, limit)
}

/** Discovery uses OLD positive evidence only. A proposed selector and its
 * scores cannot define its own answer key. The matcher is used a second time
 * as a veto against missing rows, ties, extra hits, or changed node identity. */
export function propose(fp: FingerprintV1, adapter: LocalRootAdapter): { candidates: Candidate[] } {
  const none = { candidates: [] }
  const plan = compile(fp)
  const old = adapter.query(plan, 'verify')
  if (old.decision !== 'mismatch' || !['TARGET_MISSING', 'INSUFFICIENT_EVIDENCE'].includes(old.reasonCode || '') ||
      fp.target.cardinality === 'many') return none
  const root = localRoot(fp.scope)
  const { target, region, units, identity } = fp
  const area: Element | DomRoot = region ? root.querySelector(region.css)! : root
  const role = target.must.find(f => f.kind === 'role')
  if (!role) return none
  const oldFeatures = [...target.must, ...target.signals]
  const priorNames = oldFeatures.filter(s => s.kind === 'name' || s.kind === 'text')
  const priorOps = oldFeatures.filter(s => s.kind === 'attribute' && actionKeys.includes(s.name))
  if (!priorNames.length) return none
  const rows = units ? Array.from(area.querySelectorAll(units.css)).filter(row =>
    !units.must?.some(f => !matchesFeature(row, f, area)) &&
    (!identity || row.getAttribute(identity.key) === identity.expected)) : [undefined]
  if (!rows.length || rows.length > 1000 || (units && old.verification?.unitCount !== rows.length)) return none

  let inspected = 0
  const selected: Sample[] = []
  const expected = new Set<Element>()
  for (const unit of rows) {
    const boundary = unit ?? area
    let chosen: Element | undefined
    for (const el of boundary.querySelectorAll('*')) {
      if (++inspected > 12500) return none
      if ((units && el.closest(units.css) !== unit) || !matchesFeature(el, role, boundary)) continue
      if (target.must.some(f => !matchesFeature(el, f, boundary)) || target.exclude.some(f => matchesFeature(el, f, area))) continue
      if (!priorNames.every(f => matchesFeature(el, f, boundary))) continue
      // Without a unique business-key binding, a name alone is insufficient.
      const anchored = !!units?.unitKey && (!!identity || rows.length >= 2)
      if (!anchored && !priorOps.some(f => matchesFeature(el, f, boundary))) return none
      if (chosen || isSensitive(el) || !visible(el) || writeAction.test(
        [accessibleName(el), ...actionKeys.map(k => el.getAttribute(k))].join(' '))) return none
      chosen = el
    }
    if (!chosen || expected.has(chosen)) return none
    expected.add(chosen)
    selected.push({ control: chosen, unit })
  }
  if (old.targets.some(ref => !expected.has(adapter.resolve(ref)!))) return none
  const candidates = variants(fp, selected.slice(0, 8), true).filter(candidate => agrees(candidate, adapter, expected))
  return { candidates: candidates.slice(0, limit) }
}
