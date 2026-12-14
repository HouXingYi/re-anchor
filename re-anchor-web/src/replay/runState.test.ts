import { describe, expect, it } from 'vitest'

import type { Run } from '../contracts'

import { isActive, mergeStart } from './runState'

describe('回放进度', () => {
  it('开始回执晚于终态事件时，保留已完成状态', () => {
    const ended: Run = { runId: 'r', taskId: 't', status: 'SUCCEEDED' }
    const start = { ...ended, status: 'RUNNING' }
    expect(mergeStart(ended, start)).toBe(ended)
    expect(mergeStart(ended, { ...start, runId: 'new' }).status).toBe('RUNNING')
  })
  it('暂停时仍锁定工作区，终态解除', () => {
    const run: Run = { runId: 'r', taskId: 't', status: 'PAUSED' }
    expect(isActive(run)).toBe(true)
    expect(isActive({ ...run, status: 'FAILED' })).toBe(false)
  })
})
