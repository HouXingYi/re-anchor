/**
 * 本文件职责：验证匹配证据发布门槛（canPublish）与前后一致性比对（sameEvidence）的各项边界条件。
 * 在界面/业务链路中的位置：src/features/capture/model/ 的单元测试，保障保存前一致性防线不松动。
 */

import { describe, expect, it } from 'vitest'

import type { Evidence } from '../../../lib/contracts'

import { canPublish, sameEvidence } from './evidence'

const proof: Evidence = {
  count: 3,
  documentEpoch: 'doc-1',
  contextRevision: 4,
  sdkVersion: '0.1.0',
  decision: 'matched',
  items: ['CB-201', 'CH-065', 'PO-110'],
  source: 'direct',
}

describe('保存门槛', () => {
  it('必须有正样本且无冲突和遗漏', () => {
    expect(canPublish(proof)).toBe(true)
    for (const change of [
      { count: 0 },
      { decision: 'waiting' },
      { decision: 'empty' },
      { conflicts: [{}] },
      { missingUnits: ['a'] },
    ])
      expect(canPublish({ ...proof, ...change })).toBe(false)
    expect(canPublish()).toBe(false)
  })
  it('保存前重新核对文档、上下文和对象身份', () => {
    expect(sameEvidence(proof, structuredClone(proof))).toBe(true)
    for (const change of [
      { documentEpoch: 'new' },
      { contextRevision: 5 },
      { items: ['address', 'CH-065', 'PO-110'] },
      { items: ['CH-065', 'CB-201', 'PO-110'] },
      { items: ['CB-201', 'CH-065', 'CH-065'] },
      { items: undefined },
    ])
      expect(sameEvidence(proof, { ...proof, ...change })).toBe(false)
  })
})
