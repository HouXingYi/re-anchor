import { describe, it, expect } from 'vitest'

import { task, failedRun, step, fingerprint } from '../tests/samples'
import type { Run } from '../contracts'

import { repairTarget, proposedFingerprint, rankRepairs, repairContext } from './repair'

describe('修复候选的证据边界', () => {
  it('只有当前版本的定位失败能进入修复，缺失对象、等待或自适应成功均不能进入', () => {
    const blocked: Partial<Run>[] = [
      { revision: 2 },
      { status: 'SUCCEEDED' },
      { reasonCode: 'AUTH_EXPIRED' },
      { reasonCode: 'OBJECT_MISSING' },
      { reasonCode: 'ROOT_UNAVAILABLE' },
      { reasonCode: 'AMBIGUOUS' },
      { observation: { decision: 'waiting' } },
      { observation: { decision: 'mismatch', source: 'local' } },
    ]
    for (const change of blocked)
      expect(repairTarget({ ...failedRun, ...change }, task)).toBeUndefined()
    expect(repairTarget(failedRun, task)).toEqual({ positionKey: 'target', fingerprint })
  })
  it('目标尚未验证时仅修复失败的前置步骤', () => {
    const run = { ...failedRun, targetChecked: false, stepNo: 1 }
    expect(repairTarget(run, task)).toEqual({ positionKey: step.id, fingerprint: step.locator })
    expect(repairTarget({ ...run, stepNo: 4 }, task)).toBeUndefined()
  })
  it('建议只能改变本地选择器与软特征，保留身份、排除条件和验证约束', () => {
    const option = { name: '新策略', css: '.new', signals: [{ kind: 'name', equals: '编辑' }] }
    const next = proposedFingerprint(fingerprint, ' .new ', option)
    expect(next).toEqual({
      ...fingerprint,
      target: { ...fingerprint.target, css: ['.new'], signals: option.signals },
    })
    expect(fingerprint.target.css).toEqual(['.edit'])
  })
  it('排序后仍按原始引用选择本地候选，不接受外部 CSS', () => {
    const pool = [
      { name: 'A', css: '.first' },
      { name: 'B', css: '.second' },
    ]
    const ordered = rankRepairs(pool, { candidates: [{ ref: 'c1', name: 'B', css: 'body' }] })
    expect(ordered[0]).toMatchObject({ name: 'B', index: 1, css: '.second' })
    const context = repairContext(fingerprint, pool, 'https://example.org')
    expect(JSON.stringify(context)).not.toMatch(/\.first|\.second|example\.org/)
  })
})
