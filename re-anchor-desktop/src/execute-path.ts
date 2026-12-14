import type { Page } from './browser'
import { id, sleep, until, type Input } from './common'

interface RecordedStep {
  action: string
  locator: Input
  intent: string
  value?: string
  after: Input[]
}

export interface RunData {
  taskId: string
  runId: string
  trigger: 'manual' | 'schedule' | 'validation'
  envId: string
  revision: number
  total: number
  steps: RecordedStep[]
  startUrl: string
  fingerprint: Input
}

export interface RunContext {
  data: RunData
  step: number
  paused: boolean
  cancelled: boolean
  ended: boolean
}

interface RunHost {
  open: (env: string) => Promise<Page>
  isOwner: () => boolean
  report: (message: string) => void
  journal: (
    event: 'DISPATCH_INTENT' | 'SENT' | 'VERIFIED',
    evidence?: Input,
  ) => Promise<{ dispatchAllowed: boolean }>
}

type Verdict = {
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'OUTCOME_UNKNOWN'
  message: string
  reasonCode?: string
  observation?: Input
  decision?: string
  targetChecked?: boolean
  hitCount?: number
}

// The journal never receives DOM, raw input text or one-shot browser tokens.
function observe(result: Input) {
  const {
    decision,
    source,
    missingUnits,
    verification,
    conflicts,
    reasonCode,
    count,
    rawCount,
    documentEpoch,
    sdkVersion,
  } = result
  return {
    decision,
    source,
    missingUnits,
    verification,
    conflicts,
    reasonCode,
    count,
    rawCount,
    documentEpoch,
    sdkVersion,
    rawDiff: { count: rawCount },
    finalDiff: { count, missingUnits },
  }
}

function targetVerdict(result: Input): Verdict {
  const success = result.decision === 'matched' || result.decision === 'empty'
  return {
    status: success ? 'SUCCEEDED' : 'FAILED',
    targetChecked: true,
    hitCount: result.count,
    decision: result.decision,
    observation: observe(result),
    reasonCode: success ? undefined : result.reasonCode || 'TARGET_MISMATCH',
    message: success ? '已核验目标' : '目标需要核对',
  }
}

async function verifyEffects(page: Page, step: RecordedStep) {
  if (!step.after?.length) throw Error('缺少动作后置条件')
  for (const assertion of step.after) {
    await until(
      async () => {
        // An action can navigate. Wait for the new document to bind without replaying the action.
        const check = await page.command('replay.check', { assertion }).catch(() => undefined)
        if (check?.reason === 'AUTH_EXPIRED') throw Error('登录已失效，请人工复核上一步结果')
        return check?.passed || undefined
      },
      7000,
      '动作后置条件未满足',
    )
  }
}

export async function executePath(run: RunContext, host: RunHost): Promise<Verdict> {
  const { data } = run
  let failureReason = 'PAGE_UNAVAILABLE'
  let awaitingProof = false

  async function checkpoint() {
    while (run.paused && !run.cancelled) await sleep(75)
    if (run.cancelled || !host.isOwner()) throw Error('CANCELLED')
  }

  async function readWhenReady(page: Page, method: string, payload: Input) {
    return until(async () => {
      await checkpoint()
      const result = await page.command(method, payload)
      return result.decision === 'waiting' ? undefined : result
    })
  }

  async function performOnce(page: Page, step: RecordedStep, found: Input) {
    await checkpoint()
    const started = Date.now()
    const permission = await host.journal('DISPATCH_INTENT', observe(found))
    if (!permission.dispatchAllowed) throw Error('步骤未获授权')
    // Once dispatch is recorded, an interruption requires manual review until VERIFIED.
    awaitingProof = true
    await checkpoint()
    const sent = await page.command('replay.perform', {
      token: found.token,
      action: step.action,
      value: step.value,
    })
    if (!sent?.performed) throw Error('动作未确认')
    await host.journal('SENT')
    await verifyEffects(page, step)
    await host.journal('VERIFIED', { checks: step.after.length, durationMs: Date.now() - started })
    awaitingProof = false
  }

  try {
    const page = await host.open(id(data.envId))
    await checkpoint()
    await page.navigate(data.startUrl)
    for (const [index, step] of data.steps.entries()) {
      await checkpoint()
      run.step = index + 1
      host.report(step.intent)
      failureReason = 'STEP_NOT_FOUND'
      const found = await readWhenReady(page, 'replay.locate', { locator: step.locator })
      if (found.decision !== 'matched' || found.count !== 1 || !found.token) {
        return {
          status: 'FAILED',
          message: '前置步骤无法唯一定位',
          reasonCode: found.reasonCode || failureReason,
          observation: observe(found),
        }
      }
      await performOnce(page, step, found)
    }

    failureReason = 'ROOT_UNAVAILABLE'
    const result = await readWhenReady(page, 'matcher.preview', { fingerprint: data.fingerprint })
    await checkpoint()
    return targetVerdict(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (awaitingProof)
      return { status: 'OUTCOME_UNKNOWN', reasonCode: 'UNVERIFIED_ACTION', message }
    if (run.cancelled) return { status: 'CANCELLED', message: '已停止回放' }
    return { status: 'FAILED', reasonCode: failureReason, message }
  }
}
