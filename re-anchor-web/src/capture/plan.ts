import type {
  Analysis,
  Appearance,
  Candidate,
  Condition,
  FP,
  Mode,
  PickedTarget,
} from '../contracts'
import { modeOf } from '../shared/rules'

export type Draft = {
  index: number
  intent: string
  css: string
  appearance: Appearance
  mode: Mode
  position: number
  condition: Condition
}
export function candidatesOf(pick: PickedTarget): Candidate[] {
  return pick.candidates?.length
    ? pick.candidates
    : [{ name: '点选元素', fingerprint: pick.fingerprint }]
}
export function makeDraft(pick: PickedTarget, advice?: Analysis): Draft {
  const choices = candidatesOf(pick)
  const index = advice && choices[advice.candidateIndex] ? advice.candidateIndex : 0
  const fp = choices[index].fingerprint
  const css = advice?.css?.trim() || fp.target.css[0] || ''
  return {
    index,
    css,
    intent: advice?.intent || pick.intent || fp.intent,
    appearance: advice?.appearance || pick.appearance || { kind: 'none' },
    mode: advice?.mode || modeOf(fp),
    position: advice?.position || fp.position || 1,
    condition: advice?.condition || fp.condition || { css: ':scope', op: 'contains', value: '' },
  }
}
export function draftProblem(d: Draft) {
  if (d.intent.trim().length > 4096) return '屏蔽意图最多 4096 个字符。'
  if (!d.intent.trim()) return '请描述你想屏蔽的目标。'
  if (!d.css.trim()) return '请选择候选方案或补充 CSS。'
  if (d.css.trim().length > 2048) return '目标 CSS 最多 2048 个字符，请简化选择器。'
  if (d.mode === 'position' && (!Number.isInteger(d.position) || d.position < 1))
    return '位置从 1 开始。'
  if (d.mode === 'position' && d.position > 1_000_000) return '位置不能超过 100 万。'
  if (d.mode === 'condition') {
    if ((d.condition.and?.length ?? 0) > 3) return '最多支持四个同时满足的条件。'
    for (const condition of [d.condition, ...(d.condition.and || [])]) {
      if (!condition.css.trim() || !condition.value.trim()) return '请补充要比较的字段和数值。'
      if (condition.css.length > 2048) return '行内字段 CSS 最多 2048 个字符。'
      if (condition.value.length > 256) return '比较值最多 256 个字符。'
      if (condition.attribute && !/^[A-Za-z_][\w:.-]{0,99}$/.test(condition.attribute))
        return '请填写有效的属性名，例如 data-stock。留空时比较文字。'
      if (
        !['contains', 'equals'].includes(condition.op) &&
        !Number.isFinite(Number(condition.value))
      )
        return '大小比较需要填写数字。'
    }
  }
  if (d.appearance.kind === 'region' && !d.appearance.css?.trim())
    return '请填写独立的上级区域 CSS，或选择不参与统计。'
  if (d.appearance.kind === 'region' && (d.appearance.css?.length ?? 0) > 2048)
    return '出现条件 CSS 最多 2048 个字符。'
  return ''
}
export function toFingerprint(choices: Candidate[], draft: Draft): FP {
  const original = choices[draft.index].fingerprint
  const fp: FP = { ...original, mode: draft.mode, intent: draft.intent.trim() }
  delete fp.position
  delete fp.condition
  if (draft.mode === 'position') fp.position = draft.position
  if (draft.mode === 'condition') {
    fp.condition = { ...draft.condition }
    if (!fp.condition.attribute) delete fp.condition.attribute
  }
  if (draft.css.trim() !== original.target.css[0]) {
    // A replacement selector describes a new target. Inherited row keys or
    // similarity signals could otherwise silently recover the old element.
    delete fp.region
    delete fp.units
    delete fp.identity
    fp.target = {
      cardinality: draft.mode === 'specific' ? 'one' : 'many',
      css: [draft.css.trim()],
      must: [{ kind: 'visible', equals: true }],
      exclude: [],
      signals: [],
    }
    fp.verify = { ready: 'documentReady', coverage: 'target', empty: 'reject' }
  }
  return fp
}
