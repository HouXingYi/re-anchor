import { describe, it, expect } from 'vitest'
import { candidatesOf, draftProblem, makeDraft, toFingerprint } from './plan'
import type { Analysis, FP } from '../contracts'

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
const suggestion: Analysis = {
  intent: '屏蔽所有行',
  candidateIndex: 1,
  confidence: 88,
  reason: '相同操作',
  risks: [],
  source: 'fixture',
  mode: 'many',
  appearance: { kind: 'page' },
  pattern: '^https',
}
describe('采集意图和匹配范围', () => {
  it('AI 不可用时保留本地候选，默认不统计', () => {
    const draft = makeDraft(pick)
    expect(draft.mode).toBe('specific')
    expect(draft.appearance.kind).toBe('none')
    expect(toFingerprint(pick.candidates, draft).target).toEqual(fp.target)
  })
  it('采集空候选保留手动调整入口', () => {
    expect(candidatesOf({ ...pick, candidates: [] })).toEqual([
      { name: '点选元素', fingerprint: fp },
    ])
  })
  it('推荐批量范围时沿用候选和区域', () => {
    const draft = makeDraft(pick, suggestion)
    expect(toFingerprint(pick.candidates, draft)).toMatchObject({
      mode: 'many',
      target: many.target,
    })
  })
  it('指定位置从 1 开始，不能同时写入条件', () => {
    const draft = makeDraft(pick, { ...suggestion, mode: 'position', position: 3 })
    expect(toFingerprint(pick.candidates, draft).position).toBe(3)
    expect(toFingerprint(pick.candidates, draft)).not.toHaveProperty('condition')
    expect(draftProblem({ ...draft, position: 0 })).toBeTruthy()
    expect(draftProblem({ ...draft, position: 1_000_001 })).toBeTruthy()
  })
  it('条件比较先校验输入，数值阈值 0 有效', () => {
    const draft = makeDraft(pick, {
      ...suggestion,
      mode: 'condition',
      condition: { css: '.stock', op: 'lte', value: '零' },
    })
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
    const draft = makeDraft(pick, {
      ...suggestion,
      mode: 'condition',
      condition: { css: '.stock', op: 'contains', value: '长'.repeat(257) },
    })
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
  it('出现区域不明确时禁止保存空 CSS', () => {
    expect(draftProblem({ ...makeDraft(pick), appearance: { kind: 'region' } })).toBeTruthy()
  })
})
