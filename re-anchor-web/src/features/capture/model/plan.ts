/**
 * 本文件职责：管理单个采集目标的表单草稿模型（Draft），负责候选提取、草稿初始化、字段合法性校验与最终元素指纹组装。
 * 在界面/业务链路中的位置：位于 src/features/capture/model/，衔接采集配置面板（Options）、草稿画板（board.ts）与实时验证服务（verification.ts）。
 */

import type {
  Candidate,
  Condition,
  FP,
  Mode,
  PickedTarget,
  TextFilter,
} from '../../../lib/contracts'
import { modeOf } from '../../../shared/utils/rules'

/** 单个采集目标的可编辑匹配参数草稿。 */
export type Draft = {
  index: number
  intent: string
  css: string
  unconfirmedCss?: string
  mode: Mode
  position: number
  condition: Condition
  /** CSS-First 规则的可选文本内容过滤（B 方案）。 */
  textFilter?: TextFilter | null
}

/**
 * 提取点选结果中的候选方案列表；若后端/扩展未提供多候选，则将基础指纹包装为唯一默认候选。
 *
 * @param pick 网页点选或 AI 解析得到的目标载体
 */
export function candidatesOf(pick: PickedTarget): Candidate[] {
  return pick.candidates?.length
    ? pick.candidates
    : [{ name: '点选元素', fingerprint: pick.fingerprint }]
}

/**
 * 根据点选结果生成初始草稿。
 * 若存在歧义（clarification.kind === 'ambiguous'）或整块区域但无候选方案，
 * 会将当前 CSS 记为 unconfirmedCss，强制用户主动确认候选或改写 CSS 后才能进入验证与保存。
 *
 * @param pick 网页点选或 AI 解析得到的目标载体
 */
export function makeDraft(pick: PickedTarget): Draft {
  const fp = candidatesOf(pick)[0].fingerprint
  if (fp.schemaVersion === 2 && fp.enginePolicy === 'css-v1') {
    return {
      index: 0,
      css: fp.selector || '',
      intent: pick.intent || fp.intent || '',
      mode: 'specific',
      position: 1,
      condition: { css: ':scope', op: 'contains', value: '' },
      textFilter: fp.textFilter ?? null,
    }
  }
  const css = fp.target?.css?.[0] || ''
  const kind = pick.clarification?.kind
  const unresolved = kind === 'ambiguous' || (kind === 'region' && !pick.candidates.length)
  return {
    index: 0,
    css,
    ...(unresolved && { unconfirmedCss: css.trim() }),
    intent: pick.intent || fp.intent,
    mode: unresolved ? 'specific' : modeOf(fp),
    position: fp.position || 1,
    condition: fp.condition || { css: ':scope', op: 'contains', value: '' },
  }
}

/**
 * 判断草稿是否仍处于「待用户主动确认候选范围或自定义 CSS」状态。
 * 只要用户仍保留着歧义初始 CSS 且未选择候选方案，就返回 true。
 *
 * @param draft 当前目标草稿
 */
export function requiresCandidateChoice(draft: Draft) {
  return draft.unconfirmedCss !== undefined && draft.unconfirmedCss === draft.css.trim()
}

/**
 * 校验单条目标草稿在进入页面预览/保存前的全部本地输入约束（意图长度、CSS 长度、位置范围、复合条件合法性等）。
 *
 * @param d 待校验的目标草稿
 * @returns 首个错误提示文案；全部合法时返回空串
 */
export function draftProblem(d: Draft) {
  if (requiresCandidateChoice(d)) return '点选范围待确认。'
  if (d.intent.trim().length > 4096) return '屏蔽意图最多 4096 个字符。'
  if (!d.intent.trim()) return '请描述你想屏蔽的目标。'
  if (!d.css.trim()) return '请选择候选方案或补充 CSS。'
  if (d.css.trim().length > 2048) return '目标 CSS 最多 2048 个字符，请简化选择器。'
  if (d.textFilter && d.textFilter.value.length > 256) return '文本过滤内容最多 256 个字符。'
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
  return ''
}

/**
 * 将用户选定的候选方案与表单草稿合并编译为最终提交/预览用的元素指纹（FP）。
 * 若用户手动改写了目标 CSS，会主动清除原对象绑定的 region/units/identity 与相似度信号，
 * 但保留 frame/openShadow 等穿透上下文（scope）。
 *
 * @param choices 当前目标的候选方案数组
 * @param draft 用户编辑后的目标草稿
 */
export function toFingerprint(choices: Candidate[], draft: Draft): FP {
  const original = choices[draft.index].fingerprint
  if (original.schemaVersion === 2 && original.enginePolicy === 'css-v1') {
    const selector = draft.css.trim()
    const filterValue = draft.textFilter?.value?.trim()
    return {
      schemaVersion: 2,
      enginePolicy: 'css-v1',
      intent: draft.intent.trim() || original.intent || '自定义目标',
      scope: original.scope,
      selector,
      ...(selector === original.selector && original.fallbackSelectors?.length
        ? { fallbackSelectors: original.fallbackSelectors }
        : {}),
      ...(filterValue && draft.textFilter
        ? { textFilter: { op: draft.textFilter.op, value: filterValue } }
        : {}),
    }
  }
  const fp: FP = { ...original, mode: draft.mode, intent: draft.intent.trim() }
  delete fp.position
  delete fp.condition
  if (original.target.take !== undefined && draft.mode !== 'many') {
    fp.target = { ...original.target }
    delete fp.target.take
  }
  if (draft.mode === 'position') fp.position = draft.position
  if (draft.mode === 'condition') {
    fp.condition = { ...draft.condition }
    if (!fp.condition.attribute) delete fp.condition.attribute
  }
  if (draft.css.trim() !== original.target.css[0]) {
    // 替换后的 CSS 指向一个全新的定位策略：必须剥离旧行键、区域与相似度回退信号，
    // 防止匹配引擎忽略新选择器而静默捞回旧元素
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
