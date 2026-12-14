import { describe, expect, it } from 'vitest'

import { fingerprint, step, task } from '../tests/samples'
import type { PickedTarget } from '../contracts'

import { initialRecording, recordingReducer, type RecordingAction } from './recording'
import { availableScopes, describeCandidates, textForScope } from './intent'

const pick: PickedTarget = {
  intent: fingerprint.intent,
  fingerprint,
  candidates: [
    { name: '指定商品', fingerprint },
    {
      name: '逐行匹配',
      fingerprint: {
        ...fingerprint,
        identity: undefined,
        intent: '包括新增商品',
        target: { ...fingerprint.target, cardinality: 'onePerUnit' },
      },
    },
  ],
}
const record = (...actions: RecordingAction[]) => actions.reduce(recordingReducer, initialRecording)
const start = { type: 'start', url: task.startUrl } as const
const recorded = { type: 'step', step } as const

describe('采集生命周期', () => {
  it('取消点选保留已录制路径，点选成功后冻结路径，不追加迟到事件', () => {
    const resumed = record(start, recorded, { type: 'togglePick' }, { type: 'cancelPick' })
    expect(resumed.phase).toBe('record')
    expect(resumed.steps).toEqual([step])
    const editing = record(
      start,
      recorded,
      { type: 'togglePick' },
      { type: 'picked', target: pick },
      recorded,
    )
    expect(editing.phase).toBe('editing')
    expect(editing.steps).toEqual([step])
    expect(editing.target).toEqual(pick)
    expect(recordingReducer(editing, { type: 'togglePick' })).toEqual(editing)
  })
  it('已有任务修订保留版本与路径，重新录制时清空旧状态', () => {
    const editing = record({ type: 'revise', task })
    expect(editing.revision).toEqual(task)
    expect(editing.steps).toEqual(task.steps)
    expect(recordingReducer(editing, start)).toEqual({
      ...initialRecording,
      startUrl: task.startUrl,
      phase: 'record',
    })
  })
  it('切换范围可替换系统描述，但保留人工文本', () => {
    expect(availableScopes(pick)).toEqual(['one', 'onePerUnit'])
    expect(textForScope(pick, pick.intent, 'onePerUnit')).toBe('包括新增商品')
    expect(textForScope(pick, '自定义描述', 'onePerUnit')).toBe('自定义描述')
  })
  it('外发上下文仅含引用和特征类别，不传业务键、选择器、域名或反馈中的凭据', () => {
    const context = describeCandidates(pick.candidates, pick.intent, 'one', 'token=secret')
    expect(context.candidates[0]).toEqual({ ref: 'c0', name: '指定商品', cardinality: 'one' })
    expect(JSON.stringify(context)).not.toMatch(
      /CB-201|example\.org|data-item|\.edit|\.address|secret/,
    )
  })
})
