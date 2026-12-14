import { describe, expect, it } from 'vitest'

import type { Candidate, Fingerprint, PickedTarget } from '../contracts'

import { candidatePlan, localCandidates } from './candidates'

const fp: Fingerprint = {
  schemaVersion: 1,
  enginePolicy: 'dom-v1',
  intent: '逐行编辑商品',
  scope: { origin: 'https://example.org', roots: [] },
  target: {
    cardinality: 'onePerUnit',
    css: ['.edit'],
    signals: [{ kind: 'attribute', name: 'data-op', equals: 'edit' }],
  },
}

const primary = { name: '按行查找', fingerprint: fp }

const attr = {
  name: '稳定操作属性',
  fingerprint: { ...fp, target: { ...fp.target, css: ['[data-op="edit"]'] } },
}
const single: Candidate = {
  name: '单个',
  fingerprint: { ...fp, target: { ...fp.target, cardinality: 'one' } },
}
const pick: PickedTarget = {
  intent: fp.intent,
  fingerprint: fp,
  candidates: [primary, single, attr, attr],
}
describe('本地候选边界', () => {
  it('模型排序只针对同范围的本地引用，未知引用、重复、模型 CSS 都不执行', () => {
    const pool = localCandidates(pick)
    expect(pool.filter((c) => c.fingerprint.target.cardinality === 'onePerUnit')).toHaveLength(2)
    const options = candidatePlan(pool, 'onePerUnit', ' 保留单元约束 ', {
      candidates: [
        { ref: 'c99', name: '不存在' },
        { ref: 'c1', name: '单个' },
        { ref: 'c2', name: '属性', css: 'body', explanation: '可复核' },
        { ref: 'c2', name: '重复' },
        { ref: 'c0', name: '逐行' },
      ],
    })
    expect(options.map((o) => o.name)).toEqual(['稳定操作属性', '按行查找'])
    expect(options[0].fingerprint.target.css).toEqual(attr.fingerprint.target.css)
    expect(options[0].explanation).toBe('可复核')
    expect(options[0].fingerprint.intent).toBe('保留单元约束')
    expect(fp.intent).toBe('逐行编辑商品')
  })
  it('只补充未提供的稳定属性候选，保留人工修订', () => {
    const pool = localCandidates(
      { ...pick, candidates: [primary] },
      { ...fp, target: { ...fp.target, css: ['button'] } },
    )
    expect(pool.map((c) => c.name)).toEqual(['按行查找', '用户调整的局部 CSS', '稳定操作属性'])
    expect(candidatePlan(pool, 'one', '单个')).toEqual([])
  })
  it('未提供模型时可以继续人工复核', () => {
    const local = candidatePlan(localCandidates(pick), 'one', '某一件商品')
    expect(local.map((c) => c.name)).toEqual(['单个', '稳定操作属性'])
  })
})
