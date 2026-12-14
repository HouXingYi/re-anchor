import { randomUUID } from 'node:crypto'
import type { Page } from './browser'
import { api, Emit, id, Input, Space } from './common'
import { executePath, type RunContext, type RunData } from './execute-path'

// Owns the workspace lease and run lifecycle. Page actions are confined to executePath.
export class Replay {
  private clientInstanceId = randomUUID()
  private workspaceEpoch = 1
  private active?: RunContext
  private claiming = false
  private polling = false
  space: Space = 'browse'
  constructor(
    private open: (env: string) => Promise<Page>,
    private emit: Emit,
    private request = api,
  ) {}
  get busy() {
    return this.claiming || !!this.active
  }
  private get control() {
    return { clientInstanceId: this.clientInstanceId, workspaceEpoch: this.workspaceEpoch }
  }
  private heartbeat() {
    return this.request('/control/session', 'PUT', {
      ...this.control,
      workspace: this.space === 'testing' ? 'cases' : this.space,
    })
  }
  set(space: Space) {
    if (this.busy && space !== this.space) throw Error('请先停止当前回放')
    if (this.space !== space) {
      this.space = space
      this.workspaceEpoch++
    }
  }
  async poll() {
    if (this.polling || this.claiming) return
    this.polling = true
    const revision = this.workspaceEpoch
    try {
      const state = await this.heartbeat()
      if (this.busy || state.activeRun || this.space !== 'replay') return
      const queue: Input[] = await this.request('/pending-runs')
      const item = queue.find((payload) => payload.grantId && !payload.blockedReason)
      if (item && this.workspaceEpoch === revision && !this.busy)
        await this.start({
          taskId: item.taskId,
          trigger: 'schedule',
          expectedRev: item.revision,
          grantId: item.grantId,
        })
    } finally {
      this.polling = false
    }
  }
  async start(input: Input) {
    if (this.space !== 'replay' || this.busy) throw Error('请先进入空闲的回放工作区')
    this.claiming = true
    try {
      const taskId = id(input.taskId)
      await this.heartbeat()
      if (input.repairId && input.confirmed !== true) throw Error('请确认复验路径')
      const data: RunData = input.repairId
        ? await this.request('/repairs/' + id(input.repairId) + '/validations', 'POST', {
            ...this.control,
            confirmed: true,
          })
        : await this.request('/runs', 'POST', {
            ...this.control,
            taskId,
            trigger: input.trigger || 'manual',
            expectedRev: input.expectedRev,
            grantId: id(input.grantId),
          })
      id(data.runId)
      const run: RunContext = { data, step: 0, paused: false, cancelled: false, ended: false }
      this.active = run
      this.progress(run, 'RUNNING', '正在打开起始页')
      void this.execute(run)
      return { runId: data.runId }
    } finally {
      this.claiming = false
    }
  }
  private progress(run: RunContext, status: string, message: string, extras: Input = {}) {
    const { runId, taskId, trigger, revision, total, envId } = run.data
    this.emit('replay.progress', {
      runId,
      taskId,
      trigger,
      revision,
      total,
      envId,
      stepNo: run.step,
      status,
      message,
      ...extras,
    })
  }
  private transition(run: RunContext, status: string, extras: Input = {}) {
    return this.request('/runs/' + id(run.data.runId) + '/transitions', 'POST', {
      ...this.control,
      stepNo: run.step,
      status,
      ...extras,
    })
  }
  async command(method: string, payload: Input) {
    if (this.space !== 'replay') throw Error('请切换至回放区')
    if (method === 'replay.start') return this.start(payload)
    if (method === 'replay.review' && payload.confirmed === true && !this.busy) {
      await this.heartbeat()
      return this.request('/runs/' + id(payload.runId) + '/transitions', 'POST', {
        ...this.control,
        status: 'REVIEWED',
        confirmed: true,
      })
    }
    const run = this.active
    if (!run || run.ended || (payload.runId && payload.runId !== run.data.runId))
      throw Error('当前运行已结束')
    if (method === 'replay.stop') {
      run.cancelled = true
      return
    }
    if (method === 'replay.pause' && !run.paused) {
      run.paused = true
      try {
        await this.transition(run, 'PAUSED')
      } catch (e) {
        run.paused = false
        throw e
      }
      if (!run.ended) this.progress(run, 'PAUSED', '已暂停，尚未核实的动作不会重发')
    } else if (method === 'replay.resume' && run.paused) {
      await this.transition(run, 'RUNNING')
      run.paused = false
      if (!run.ended) this.progress(run, 'RUNNING', '继续回放')
    } else throw Error('当前状态无法执行该操作')
  }

  private async execute(run: RunContext) {
    const outcome = await executePath(run, {
      open: this.open,
      isOwner: () => this.active === run && this.space === 'replay',
      report: (message) => this.progress(run, 'RUNNING', message),
      journal: (event, evidence) =>
        this.request('/runs/' + run.data.runId + '/steps/' + run.step + '/events', 'POST', {
          ...this.control,
          event,
          evidence,
        }),
    })

    run.ended = true
    try {
      const saved = await this.transition(run, outcome.status, outcome)
      this.progress(run, saved.status, saved.message || outcome.message, {
        ...outcome,
        status: saved.status,
      })
    } catch (error) {
      const status = outcome.status === 'OUTCOME_UNKNOWN' ? 'OUTCOME_UNKNOWN' : 'INTERRUPTED'
      this.progress(run, status, '运行中断，请复核记录。' + String(error))
    } finally {
      this.active = undefined
    }
  }
}
