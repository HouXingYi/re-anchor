import type { Risk, Step, Schedule, Task, Run, Repair, AIResult } from '../contracts'
import { api, invoke } from '../bridge'

export const periods = { monthly: '每月', weekly: '每周', daily: '每天', custom: '自定义' }

export type Consent = 'once' | 'schedule' | Repair

export function reviewRisks(
  steps: Step[],
  report?: AIResult,
  corrections: Record<number, Risk> = {},
) {
  return steps.map((step, index) => {
    const assessment = report?.risks?.find((item) => item.stepNo === index + 1)
    // Only the operator can override a write warning from the recorder.
    const automatic =
      step.risk === 'possibleWrite' ? step.risk : assessment?.risk || step.risk || 'unknown'
    return { risk: corrections[index] || automatic, reason: assessment?.reason }
  })
}

interface ScheduleOptions {
  cadence: Schedule['cadence']
  days: number
  anchor: string
}

export function scheduleRequest({ cadence, days, anchor }: ScheduleOptions) {
  return {
    enabled: true,
    cadence,
    zone: 'Asia/Shanghai',
    ...(cadence === 'custom' ? { days } : {}),
    ...(anchor ? { anchor: anchor + ':00' } : {}),
  }
}

interface Approval {
  task: Task
  envId: string
  consent: Consent
  risks: { risk: Risk }[]
  schedule: ScheduleOptions
}

export async function startAuthorizedRun({
  task,
  envId,
  consent,
  risks,
  schedule,
}: Approval): Promise<Run | undefined> {
  const taskId = task.id
  const expectedRev = task.activeRev
  let start: { grantId: string } | { repairId: string; confirmed: true }
  if (typeof consent === 'object') {
    // Validation creates its own one-time grant bound to the proposed path.
    start = { repairId: consent.id, confirmed: true }
  } else {
    const grant = await api<{ grantId: string }>('/grants', 'POST', {
      taskId,
      envId,
      pathDigest: task.pathDigest,
      confirmed: true,
      mode: consent,
      riskReview: risks.map(({ risk }, index) => ({ stepNo: index + 1, risk })),
    })
    if (consent === 'schedule') {
      await api('/tasks/' + taskId + '/schedule', 'PUT', scheduleRequest(schedule))
      return
    }
    start = { grantId: grant.grantId }
  }
  const { runId } = await invoke<{ runId: string }>('replay.start', {
    taskId,
    trigger: 'manual',
    expectedRev,
    ...start,
  })
  return {
    runId,
    taskId,
    status: 'RUNNING',
    revision: expectedRev,
    stepNo: 0,
    total: task.steps.length,
    trigger: 'manual',
  }
}
