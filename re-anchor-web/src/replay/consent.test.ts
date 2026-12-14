import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, invoke } from '../bridge'
import { task, step, fingerprint } from '../tests/samples'
import type { Repair } from '../contracts'

import { reviewRisks, startAuthorizedRun } from './consent'

vi.mock('../bridge', () => ({ api: vi.fn(), invoke: vi.fn() }))
afterEach(() => vi.resetAllMocks())
const approval = {
  task,
  envId: task.envId,
  risks: reviewRisks(task.steps),
  schedule: { cadence: 'monthly' as const, days: 1, anchor: '' },
}

describe('复验授权', () => {
  it('提示不能自动降低录制阶段的写入风险，人工复核可以修正', () => {
    const report = { risks: [{ stepNo: 1, risk: 'read' as const, reason: '仅读取' }] }
    expect(reviewRisks([step], report)[0].risk).toBe('possibleWrite')
    expect(reviewRisks([step], report, { 0: 'read' })[0].risk).toBe('read')
  })
  it('申请单次授权时绑定当前路径摘要，授权成功才开始回放', async () => {
    vi.mocked(api).mockResolvedValueOnce({ grantId: 'g1' })
    vi.mocked(invoke).mockResolvedValueOnce({ runId: 'r1' })
    const run = await startAuthorizedRun({ ...approval, consent: 'once' })
    expect(api).toHaveBeenCalledWith('/grants', 'POST', {
      taskId: task.id,
      envId: task.envId,
      pathDigest: task.pathDigest,
      confirmed: true,
      mode: 'once',
      riskReview: [{ stepNo: 1, risk: 'possibleWrite' }],
    })
    expect(invoke).toHaveBeenCalledWith('replay.start', {
      taskId: task.id,
      trigger: 'manual',
      expectedRev: 3,
      grantId: 'g1',
    })
    expect(run).toMatchObject({ status: 'RUNNING', runId: 'r1' })
  })
  it('授权失效时不执行后续操作', async () => {
    vi.mocked(api).mockRejectedValueOnce(Error('GRANT_STALE'))
    await expect(startAuthorizedRun({ ...approval, consent: 'once' })).rejects.toThrow(
      'GRANT_STALE',
    )
    expect(invoke).not.toHaveBeenCalled()
  })
  it('定时授权只保存周期，不发起手动回放', async () => {
    vi.mocked(api).mockResolvedValueOnce({ grantId: 'scheduled' })
    await startAuthorizedRun({
      ...approval,
      consent: 'schedule',
      schedule: { cadence: 'custom', days: 5, anchor: '2026-12-15T10:30' },
    })
    expect(api).toHaveBeenLastCalledWith('/tasks/t1/schedule', 'PUT', {
      enabled: true,
      cadence: 'custom',
      zone: 'Asia/Shanghai',
      days: 5,
      anchor: '2026-12-15T10:30:00',
    })
    expect(invoke).not.toHaveBeenCalled()
  })
  it('修复验证使用候选专属授权，不复用旧路径凭据', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ runId: 'proof' })
    const consent: Repair = {
      id: 'repair',
      runId: 'r1',
      baseRevision: 3,
      positionKey: 'target',
      fingerprint,
      status: 'PENDING',
    }
    await startAuthorizedRun({ ...approval, consent })
    expect(api).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledWith('replay.start', {
      taskId: task.id,
      expectedRev: 3,
      trigger: 'manual',
      repairId: consent.id,
      confirmed: true,
    })
  })
})
