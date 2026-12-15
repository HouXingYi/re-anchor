import {
  accessibleName,
  compile,
  type FingerprintV1,
  type LocalRootAdapter,
  type Signal,
} from '@re-anchor/matcher'
import { actionKeys, attr, safeAttr, simpleClass } from './anchors'
import { safeText } from './controls'

export type Candidate = {
  name: string
  explanation: string
  fingerprint: FingerprintV1
  count?: number
}
export type Sample = { control: Element; unit?: Element }
type Strategy = 'capture' | 'repair'
const MAX_CANDIDATES = 6
const SAMPLE_LIMIT = 8

function sharedAttribute(sample: Sample[]) {
  const { control } = sample[0]
  for (const key of actionKeys) {
    const value = control.getAttribute(key) || ''
    if (!safeAttr(value) || safeText(value) !== value) continue
    if (sample.every((entry) => entry.control.getAttribute(key) === value)) {
      return { kind: 'attribute' as const, name: key, equals: value, weight: 3 }
    }
  }
}

// 每个策略仅调整直接 CSS 和软特征，保留身份、硬条件、区域以及排除条件。
function variants(base: FingerprintV1, sample: Sample[], strategy: Strategy) {
  const candidates: Candidate[] = []
  const { control, unit } = sample[0]
  const label = safeText(accessibleName(control))
  if (
    !label ||
    label.includes('[脱敏]') ||
    !sample.every((s) => accessibleName(s.control) === label)
  )
    return candidates
  const name: Signal = { kind: 'name', equals: label, weight: 4 }
  const tag: Signal = { kind: 'tag', equals: control.localName, weight: 2 }
  const rowClass = unit && simpleClass(unit)
  const ancestor: Signal | undefined =
    rowClass && sample.every((s) => s.unit?.classList.contains(rowClass))
      ? { kind: 'ancestor', css: '.' + CSS.escape(rowClass), weight: 3 }
      : undefined
  const cls = simpleClass(control)
  const sharedClass =
    cls && sample.every((s) => s.control.classList.contains(cls))
      ? '.' + CSS.escape(cls)
      : undefined

  const attribute = sharedAttribute(sample)
  const add = (name: string, explanation: string, css: string, signals: Signal[]) => {
    const fingerprint = structuredClone(base)
    fingerprint.target.css = [css]
    fingerprint.target.signals = signals
    if (JSON.stringify(fingerprint.target) === JSON.stringify(base.target)) return
    candidates.push({ name, explanation, fingerprint })
  }
  if (strategy === 'repair' && sharedClass && attribute && ancestor) {
    add('当前样式与行上下文', '新样式只用作入口，同时核对名称、操作属性和所属行。', sharedClass, [
      name,
      attribute,
      ancestor,
    ])
  }
  if (attribute) {
    add(
      '稳定操作属性',
      '不依赖按钮和行的样式名。核对操作属性、角色和名称。',
      attr(attribute.name, attribute.equals),
      [name, attribute, tag],
    )
  }
  if (ancestor && unit) {
    const selector = CSS.escape(unit.localName) + ancestor.css + ' ' + CSS.escape(control.localName)
    // 即使按行定位，操作属性冲突也应阻止自动选中。
    const signals = attribute ? [name, ancestor, attribute, tag] : [name, ancestor, tag]
    add(
      '行内角色与名称',
      '从行容器和标签进入，按控件名称和行结构消歧，保留操作属性检查。',
      selector,
      signals,
    )
  }
  return candidates
}

export function agrees(candidate: Candidate, adapter: LocalRootAdapter, expected: Set<Element>) {
  const match = adapter.query(compile(candidate.fingerprint), 'verify')
  return (
    match.decision === 'matched' &&
    match.source === 'direct' &&
    match.targets.length === expected.size &&
    match.targets.every((ref) => expected.has(adapter.resolve(ref)!))
  )
}

export function verifiedVariants(
  base: FingerprintV1,
  samples: Sample[],
  expected: Set<Element>,
  adapter: LocalRootAdapter,
  strategy: Strategy,
) {
  // 少量样本用于提取共同特征，验证阶段则逐一比对全部节点。
  return variants(base, samples.slice(0, SAMPLE_LIMIT), strategy)
    .filter((candidate) => agrees(candidate, adapter, expected))
    .slice(0, MAX_CANDIDATES)
}

export function enrich(candidates: Candidate[], clicked: Element, adapter: LocalRootAdapter) {
  const bases: Candidate[] = []
  const extra: Candidate[] = []
  for (const base of candidates) {
    const fp = base.fingerprint
    const match = adapter.query(compile(fp), 'verify')
    if (match.decision !== 'matched') continue
    const controls = match.targets
      .map((ref) => adapter.resolve(ref))
      .filter((node): node is Element => !!node)
    if (!controls.includes(clicked)) continue
    if (fp.target.cardinality === 'many' && controls.length < 2) continue
    bases.push({ ...base, count: controls.length })
    if (clicked.matches('a[href],[role=link]')) continue
    const samples = controls.slice(0, SAMPLE_LIMIT).map((control) => ({
      control,
      unit: fp.units ? (control.closest(fp.units.css) ?? undefined) : undefined,
    }))
    extra.push(
      ...verifiedVariants(fp, samples, new Set(controls), adapter, 'capture').map((candidate) => ({
        ...candidate,
        count: controls.length,
      })),
    )
  }
  // 原始单项与逐行方案保持在派生候选之前。
  return [...bases, ...extra].slice(0, MAX_CANDIDATES)
}
