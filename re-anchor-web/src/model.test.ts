import { describe, expect, it } from 'vitest'
import { canPublish, candidatePlan, compare, isActive, localCandidates, maskText, sameEvidence, summarize, validURL } from './model'
import type { Candidate, Evidence, Fingerprint, Pick, Run } from './model'

const fp: Fingerprint = {
  schemaVersion: 1, enginePolicy: 'dom-v1', intent: '逐行编辑商品',
  scope: { origin: 'https://example.org', roots: [] },
  target: { cardinality: 'onePerUnit', css: ['.edit'], signals: [{ kind: 'attribute', name: 'data-op', equals: 'edit' }] },
}
const primary = { name: '按行查找', fingerprint: fp }
const attr = { name: '稳定操作属性', fingerprint: { ...fp, target: { ...fp.target, css: ['[data-op="edit"]'] } } }
const single: Candidate = { name: '单个', fingerprint: { ...fp, target: { ...fp.target, cardinality: 'one' } } }
const pick: Pick = { intent: fp.intent, fingerprint: fp, candidates: [primary, single, attr, attr] }
const proof: Evidence = {
  count: 3, documentEpoch: 'doc-1', contextRevision: 4, sdkVersion: '0.1.0', decision: 'matched',
  items: ['CB-201', 'CH-065', 'PO-110'], source: 'direct',
}
describe('本地候选边界', () => {
  it('模型排序只针对同范围的本地引用，未知引用、重复、模型 CSS 都不执行', () => {
    const pool = localCandidates(pick)
    expect(pool.filter(c => c.fingerprint.target.cardinality === 'onePerUnit')).toHaveLength(2)
    const options = candidatePlan(pool, 'onePerUnit', ' 保留单元约束 ', { candidates: [
      { ref: 'c99', name: '不存在' }, { ref: 'c1', name: '单个' },
      { ref: 'c2', name: '属性', css: 'body', explanation: '可复核' }, { ref: 'c2', name: '重复' },
      { ref: 'c0', name: '逐行' },
    ] })
    expect(options.map(o => o.name)).toEqual(['稳定操作属性', '按行查找'])
    expect(options[0].fingerprint.target.css).toEqual(attr.fingerprint.target.css)
    expect(options[0].explanation).toBe('可复核')
    expect(options[0].fingerprint.intent).toBe('保留单元约束')
    expect(fp.intent).toBe('逐行编辑商品')
  })
  it('只补充未提供的稳定属性候选，保留人工修订', () => {
    const pool = localCandidates({ ...pick, candidates: [primary] }, { ...fp, target: { ...fp.target, css: ['button'] } })
    expect(pool.map(c => c.name)).toEqual(['按行查找', '用户调整的局部 CSS', '稳定操作属性'])
    expect(candidatePlan(pool, 'one', '单个')).toEqual([])
  })
  it('未提供模型时可以继续人工复核', () => {
    const local = candidatePlan(localCandidates(pick), 'one', '某一件商品')
    expect(local.map(c => c.name)).toEqual(['单个', '稳定操作属性'])
  })
})
describe('发布门槛与运行互斥', () => {
  it('必须有正样本且无冲突和遗漏', () => {
    expect(canPublish(proof)).toBe(true)
    for (const change of [{ count: 0 }, { decision: 'waiting' }, { decision: 'empty' }, { conflicts: [{}] }, { missingUnits: ['a'] }])
      expect(canPublish({ ...proof, ...change })).toBe(false)
    expect(canPublish()).toBe(false)
  })
  it('发布前重新核对文档、上下文和对象身份', () => {
    expect(sameEvidence(proof, structuredClone(proof))).toBe(true)
    for (const change of [{ documentEpoch: 'new' }, { contextRevision: 5 }, { items: ['address', 'CH-065', 'PO-110'] }])
      expect(sameEvidence(proof, { ...proof, ...change })).toBe(false)
  })
  it('暂停时仍锁定工作区，终态解除', () => {
    const run: Run = { runId: 'r', taskId: 't', status: 'PAUSED' }
    expect(isActive(run)).toBe(true)
    expect(isActive({ ...run, status: 'FAILED' })).toBe(false)
  })
})
describe('对象级报告', () => {
  it('识别同数错配，对重复命中计误选', () => {
    const expected = ['a', 'b', 'c']
    expect(compare(expected, ['a', 'a', 'address'])).toEqual({ correct: ['a'], extra: ['a', 'address'], missing: ['b', 'c'], exact: false })
    expect(compare(expected, ['a', 'c', 'b'])?.exact).toBe(true)
    expect(compare([], [])?.exact).toBe(true)
    expect(compare([], null)).toBeNull()
  })
  it('区分集合相同和断言通过，不适用不计通过', () => {
    expect(summarize([
      { id: 'a', expected: [], actual: [], passed: false, durationMs: 3 },
      { id: 'b', expected: [], actual: null, passed: false, durationMs: 0 },
      { id: 'c', expected: ['a'], actual: ['b'], durationMs: 2 },
      { id: 'd', expected: ['a'], actual: ['a'], durationMs: 4 },
    ])).toEqual({ accurate: 2, tested: 3, extra: 1, missing: 1, passed: 1, duration: 9 })
  })
})
describe('输入边界', () => {
  it('拒绝浏览器内部协议与登录凭据', () => {
    expect(validURL('example.org')).toBe('https://example.org/')
    for (const value of ['file:///d:/x', 'https://user:secret@example.org/', '', 'javascript:alert(1)']) expect(() => validURL(value)).toThrow()
  })
  it('向 AI 提交前过滤敏感文本并限制长度', () => {
    const value = maskText('token=abcdef 12345678901 SO-2026-0518 密码:abcdef demo@example.org https://site/secret')
    expect(value).not.toMatch(/abcdef|123456|SO-2026|@|https|secret/)
    expect(maskText('测'.repeat(800))).toHaveLength(512)
  })
})
