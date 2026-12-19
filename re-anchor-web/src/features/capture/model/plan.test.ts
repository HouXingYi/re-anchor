/**
 * 本文件职责：验证目标草稿初始化、候选消歧拦截、位置/复合条件参数校验及自定义 CSS 指纹剥离行为。
 * 在界面/业务链路中的位置：src/features/capture/model/ 的单元测试，覆盖 plan.ts 核心模型逻辑。
 */

import { describe, it, expect } from 'vitest'
import { candidatesOf, draftProblem, makeDraft, toFingerprint } from './plan'
import type { FP } from '../../../lib/contracts'

const fp: FP = {
  intent: '删除',
  scope: {
    roots: [
      { kind: 'frame', host: { css: 'iframe' } },
      { kind: 'openShadow', host: { css: 'x-app' } },
    ],
  },
  target: {
    css: ['#old'],
    must: [{ kind: 'name', equals: '删除' }],
    cardinality: 'one',
    signals: [{ kind: 'tag', equals: 'button' }],
  },
  units: { css: 'tr' },
  identity: { expected: '001' },
  region: { css: '.old' },
}
const many = { target: { css: ['.del'], cardinality: 'onePerUnit' } }
const pick = {
  intent: '删除',
  fingerprint: fp,
  candidates: [
    { name: '一行', fingerprint: fp },
    { name: '全部', fingerprint: many },
  ],
}

describe('采集意图和匹配范围', () => {
  it('AI 不可用时保留本地候选', () => {
    const draft = makeDraft(pick)
    expect(draft.mode).toBe('specific')
    expect(toFingerprint(pick.candidates, draft).target).toEqual(fp.target)
  })
  it('采集空候选保留手动调整入口', () => {
    expect(candidatesOf({ ...pick, candidates: [] })).toEqual([
      { name: '点选元素', fingerprint: fp },
    ])
  })
  it('同类候选需要主动选择，自定义 CSS 默认只匹配一个目标', () => {
    const candidates = [pick.candidates[1]]
    const draft = makeDraft({
      ...pick,
      candidates,
      clarification: { kind: 'ambiguous' },
    })
    expect(draftProblem(draft)).toBe('点选范围待确认。')
    expect(draftProblem({ ...draft, mode: 'many', css: ' .del ' })).toBe('点选范围待确认。')
    const specified = { ...draft, css: '.delete-one' }
    expect(draftProblem(specified)).toBe('')
    expect(toFingerprint(candidates, specified).target.cardinality).toBe('one')
    expect(draftProblem({ ...draft, unconfirmedCss: undefined, mode: 'many' })).toBe('')
  })
  it('可核验的整块区域和单张卡位可直接进入高亮验证', () => {
    const regionPick = { ...pick, clarification: { kind: 'region' } }
    expect(draftProblem(makeDraft(regionPick))).toBe('')
    expect(draftProblem(makeDraft({ ...regionPick, candidates: [] }))).toBe('点选范围待确认。')
    const card: FP = {
      ...fp,
      target: {
        cardinality: 'many',
        css: ['.tile'],
        layoutGroup: { anchorCss: '.hero', side: 'right', rows: 2, columns: 3, row: 1, column: 2 },
      },
    }
    const candidates = [{ name: '第二张卡片', fingerprint: card, count: 1 }]
    const draft = makeDraft({ ...pick, fingerprint: card, candidates })
    expect(draftProblem(draft)).toBe('')
    expect(toFingerprint(candidates, draft).target.layoutGroup).toEqual(card.target.layoutGroup)
  })
  it('切换到批量候选时沿用其定位属性', () => {
    const draft = { ...makeDraft(pick), index: 1, mode: 'many' as const, css: '.del' }
    expect(toFingerprint(pick.candidates, draft)).toMatchObject({
      mode: 'many',
      target: many.target,
    })
  })
  it('指定位置从 1 开始，不能同时写入条件', () => {
    const draft = { ...makeDraft(pick), mode: 'position' as const, position: 3 }
    expect(toFingerprint(pick.candidates, draft).position).toBe(3)
    expect(toFingerprint(pick.candidates, draft)).not.toHaveProperty('condition')
    expect(draftProblem({ ...draft, position: 0 })).toBeTruthy()
    expect(draftProblem({ ...draft, position: 1_000_001 })).toBeTruthy()
  })
  it('条件比较先校验输入，数值阈值 0 有效', () => {
    const draft = makeDraft(pick)
    draft.mode = 'condition'
    draft.condition = { css: '.stock', op: 'lte', value: '零' }
    expect(draftProblem(draft)).toBeTruthy()
    draft.condition.value = '0'
    expect(draftProblem(draft)).toBe('')
    expect(toFingerprint(pick.candidates, draft).condition?.value).toBe('0')
    expect(toFingerprint(pick.candidates, draft).condition).not.toHaveProperty('attribute')
    draft.condition.attribute = 'data-stock'
    expect(draftProblem(draft)).toBe('')
    draft.condition.attribute = '[data-stock]'
    expect(draftProblem(draft)).toContain('属性名')
  })
  it('预览前按服务端上限检查条件值和选择器', () => {
    const draft = makeDraft(pick)
    draft.mode = 'condition'
    draft.condition = { css: '.stock', op: 'contains', value: '长'.repeat(257) }
    expect(draftProblem(draft)).toContain('256')
    expect(draftProblem({ ...draft, css: 'a'.repeat(2049) })).toContain('2048')
  })
  it('修改 CSS 清除旧对象的硬约束和相似度回退，保留穿透上下文', () => {
    const draft = makeDraft(pick)
    const replacement = toFingerprint(pick.candidates, { ...draft, css: '.next' })
    expect(replacement.scope).toEqual(fp.scope)
    expect(replacement.identity).toBeUndefined()
    expect(replacement.target.signals).toEqual([])
    expect(replacement.target.css).toEqual(['.next'])
    expect(fp.target.css).toEqual(['#old'])
  })
  it('CSS-First v2 规则支持直接改写 CSS 选择器与文本内容过滤（B 方案）', () => {
    const cssFp: FP = {
      schemaVersion: 2,
      enginePolicy: 'css-v1',
      intent: '包含推广标签的卡片',
      scope: { roots: [] },
      selector: '.bili-video-card',
      fallbackSelectors: ['.feed-grid > div:nth-of-type(1)'],
    }
    const cssPick = {
      intent: '包含推广标签的卡片',
      fingerprint: cssFp,
      candidates: [{ name: '视频卡片', fingerprint: cssFp }],
    }
    const draft = makeDraft(cssPick)
    expect(draft.css).toBe('.bili-video-card')
    expect(draft.textFilter).toBeNull()
    expect(draftProblem(draft)).toBe('')

    // 未改动 selector 时保留 fallbackSelectors，并支持写入 textFilter
    const withFilter = toFingerprint(cssPick.candidates, {
      ...draft,
      textFilter: { op: 'contains', value: '广告' },
    })
    expect(withFilter.schemaVersion).toBe(2)
    expect(withFilter.enginePolicy).toBe('css-v1')
    expect(withFilter.selector).toBe('.bili-video-card')
    expect(withFilter.fallbackSelectors).toEqual(['.feed-grid > div:nth-of-type(1)'])
    expect(withFilter.textFilter).toEqual({ op: 'contains', value: '广告' })

    // 改写 selector 后丢弃旧 fallbackSelectors，空文本过滤自动忽略
    const rewritten = toFingerprint(cssPick.candidates, {
      ...draft,
      css: '.bili-video-card:nth-of-type(-n+5)',
      textFilter: { op: 'contains', value: '   ' },
    })
    expect(rewritten.selector).toBe('.bili-video-card:nth-of-type(-n+5)')
    expect(rewritten.fallbackSelectors).toBeUndefined()
    expect(rewritten.textFilter).toBeUndefined()
  })
})
