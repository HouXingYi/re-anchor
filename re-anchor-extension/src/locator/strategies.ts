/**
 * @file 候选指纹派生变体扩展与 SDK 精确命中集合一致性校验器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`（`enrich`）以及 `discovery/regions.ts`、`discovery/card-groups.ts`、
 *   `discovery/resolve-groups.ts`、`locator/semantic.ts`、`locator/scoped-position.ts`（`agrees`）调用。
 * - 下游：使用 `@re-anchor/matcher` 实测每一个基础与派生候选指纹，确保对外暴露的任何方案都与预期 DOM 集合 100% 一致。
 */
import {
  accessibleName,
  compile,
  type FingerprintV1,
  type LocalRootAdapter,
  type Signal,
} from '@re-anchor/matcher'
import { actionKeys, attr, safeAttr, simpleClass } from './anchors'
import { safeText } from '../discovery/controls'

/** 单条可供用户切换或自动优选的定位候选方案。 */
export type Candidate = {
  /** 候选方案的中文短标题（如“指定元素”“每行一个”“稳定操作属性”）。 */
  name: string
  /** 面向用户展示的定位原理与稳定性说明。 */
  explanation: string
  /** 完整的 `FingerprintV1` 规则指纹。 */
  fingerprint: FingerprintV1
  /** 当前页面实测命中的元素数量。 */
  count?: number
}

/** 用于从批量命中元素中提取共同特征的采样项（控件及其可选所属行容器）。 */
type Sample = { control: Element; unit?: Element }

/** 单个目标最多向外返回的候选策略总数上限（保留原始候选在前，派生变体在后）。 */
const MAX_CANDIDATES = 6

/** 提取共同操作属性与行类名时的最大样本数上限，控制大列表分析开销。 */
const SAMPLE_LIMIT = 8

/**
 * 在采样控件中寻找所有样本值完全一致且安全的操作属性（如 `data-op="edit"`），生成属性打分信号。
 *
 * @param sample 命中控件采样列表
 * @returns 共享操作属性信号；无共同安全属性时返回 `undefined`
 */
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

/**
 * 基于已通过初验的基础指纹，在不改动身份、硬条件（`must`）、区域和排除条件的前提下，
 * 派生最多两种更抗样式改版的变体：
 * 1. “稳定操作属性”：脱离按钮和行的 CSS 类名，仅依赖共享操作属性 + 角色 + 名称；
 * 2. “行内角色与名称”：从行标签+稳定行类名切入，按控件标签/名称/行结构消歧，并保留操作属性防误配。
 *
 * @param base 基础指纹
 * @param sample 命中控件采样列表
 * @returns 派生出的候选变体数组（仍需通过 `agrees` 全量核验）
 */
// 每个策略仅调整直接 CSS 和软特征，保留身份、硬条件、区域以及排除条件。
function variants(base: FingerprintV1, sample: Sample[]) {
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

  const attribute = sharedAttribute(sample)
  const add = (name: string, explanation: string, css: string, signals: Signal[]) => {
    const fingerprint = structuredClone(base)
    fingerprint.target.css = [css]
    fingerprint.target.signals = signals
    if (JSON.stringify(fingerprint.target) === JSON.stringify(base.target)) return
    candidates.push({ name, explanation, fingerprint })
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

/**
 * 强一致性门禁：编译候选指纹并调用 `@re-anchor/matcher` 在 `verify` 模式下实测，
 * 要求必须为直接命中（`decision === 'matched' && source === 'direct'`），且命中的 DOM 元素集合
 * 与 `expected` 集合基数相同、元素一一对应。
 *
 * @param candidate 待核验的候选方案
 * @param adapter 本地 DOM 匹配适配器
 * @param expected 期望精确命中的元素集合
 * @returns 是否完全通过全量逐节点核验
 */
export function agrees(candidate: Candidate, adapter: LocalRootAdapter, expected: Set<Element>) {
  const match = adapter.query(compile(candidate.fingerprint), 'verify')
  return (
    match.decision === 'matched' &&
    match.source === 'direct' &&
    match.targets.length === expected.size &&
    match.targets.every((ref) => expected.has(adapter.resolve(ref)!))
  )
}

/**
 * 验证 `generate()` 产出的全部基础候选，剔除未命中、不包含用户所点节点或 `many` 基数不足 2 项的候选，
 * 并为非链接控件补充经全量核验的派生变体（原始候选始终排在派生候选之前，总数截断至 `MAX_CANDIDATES`）。
 *
 * @param candidates 基础候选数组
 * @param clicked 用户实际点选的目标控件
 * @param adapter 本地 DOM 匹配适配器
 * @returns 已核验并附带实际命中数 `count` 的候选数组
 */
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
    // 少量样本用于提取共同特征，验证阶段则逐一比对全部节点。
    const samples = controls.slice(0, SAMPLE_LIMIT).map((control) => ({
      control,
      unit: fp.units ? (control.closest(fp.units.css) ?? undefined) : undefined,
    }))
    const expected = new Set(controls)
    for (const candidate of variants(fp, samples)) {
      if (agrees(candidate, adapter, expected)) extra.push({ ...candidate, count: controls.length })
    }
  }
  // 原始单项与逐行方案保持在派生候选之前。
  return [...bases, ...extra].slice(0, MAX_CANDIDATES)
}
