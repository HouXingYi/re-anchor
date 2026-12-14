import { useState } from 'react'
import { Button, Progress } from 'antd'
import { ChevronRight, History, Play, Workflow } from 'lucide-react'

import type { Task, Run } from '../contracts'
import { time, label } from '../presentation'
import { useAction, useStudio } from '../shared/hooks'
import { Heading } from '../shared/components'
import { TaskPicker, StepList, EmptyTask } from '../shared/TaskSummary'
import { api } from '../bridge'

import { RunControls } from './RunControls'
import { Versions } from './Versions'
import { RepairEditor } from './RepairEditor'
import { RepairReview } from './RepairReview'
import { Outcome, RunDetail, triggerLabel } from './RunDetail'
import { ScheduleControls } from './ScheduleControls'
import { Authorization } from './Authorization'
import type { Consent } from './consent'
import { useRunHistory } from './useRunHistory'

type Props = { progress?: Run; onStart: (run: Run) => void }

export function Replay({ progress, onStart }: Props) {
  const { task } = useStudio()
  if (!task) return <EmptyTask />
  return (
    <ReplayTask
      key={task.id + ':' + task.activeRev}
      task={task}
      progress={progress?.taskId === task.id ? progress : undefined}
      onStart={onStart}
    />
  )
}

function ReplayTask({ task, progress, onStart }: Props & { task: Task }) {
  const { env, busy } = useStudio()
  const { perform, message, pending } = useAction()
  const [history, setHistory] = useState<Run>()
  const [versions, viewVersions] = useState(false)
  const [consent, authorize] = useState<Consent>()

  const { latest, active, runs, error, pendingRepairs, refresh } = useRunHistory(task.id, progress)
  const showRun = (id: string) => perform(async () => setHistory(await api<Run>('/runs/' + id)))
  return (
    <div className="panel-body">
      <header className="panel-title">
        <h2>
          <Workflow size={18} />
          任务复验
        </h2>
        <span className={'indicator ' + (active ? 'live' : '')}>
          {active ? label(latest?.status) : '就绪'}
        </span>
      </header>
      <section className="unit">
        <Heading
          extra={
            <button className="link" onClick={() => viewVersions(true)}>
              <History size={14} />
              版本记录
            </button>
          }
        >
          指纹任务
        </Heading>
        <TaskPicker />
        <div className="block-intent">{task.fingerprint.intent}</div>
        <p className="muted wrap">
          {env.name} · {task.steps.length} 步 · {task.startUrl}
        </p>
        {!active && (
          <Button
            type="primary"
            block
            icon={<Play size={15} />}
            disabled={busy || pending || latest?.status === 'OUTCOME_UNKNOWN'}
            onClick={() => authorize('once')}
          >
            手动复验
          </Button>
        )}
        {latest && (
          <div className="line">
            <strong>
              {label(latest.status)} · {latest.stepNo || 0}/{latest.total ?? task.steps.length} 步
            </strong>
            <small>
              {triggerLabel(latest.trigger)} · V{latest.revision || task.activeRev}
            </small>
          </div>
        )}
        {active && latest && (
          <>
            <Progress
              percent={
                ((latest.stepNo || 0) / Math.max(1, latest.total || task.steps.length)) * 100
              }
              showInfo={false}
              size="small"
            />
            <RunControls run={latest} disabled={pending} />
          </>
        )}
        {latest && <Outcome run={latest} />}
        {latest?.status === 'OUTCOME_UNKNOWN' && (
          <Button danger onClick={() => showRun(latest.runId)}>
            核实未决操作
          </Button>
        )}
        {active ? (
          <StepList steps={task.steps} active={latest?.stepNo} />
        ) : (
          <details>
            <summary>核对前置操作</summary>
            <StepList steps={task.steps} />
          </details>
        )}
      </section>
      {!active &&
        latest?.status === 'FAILED' &&
        latest.revision === task.activeRev &&
        !pendingRepairs.length && (
          <RepairEditor key={latest.runId} run={latest} task={task} refresh={refresh} />
        )}

      {pendingRepairs.map((repair) => (
        <RepairReview
          key={repair.id}
          repair={repair}
          taskId={task.id}
          locked={pending}
          refresh={refresh}
          showRun={showRun}
          authorize={authorize}
        />
      ))}
      <ScheduleControls task={task} locked={pending} onConfigure={() => authorize('schedule')} />
      <section className="unit">
        <Heading
          extra={
            <button className="link" disabled={active} onClick={refresh}>
              刷新
            </button>
          }
        >
          运行历史
        </Heading>
        {error && <div className="note caution">{error}</div>}
        {!runs.length && !error && <p className="muted">尚无运行记录</p>}
        {runs.map((run) => (
          <button className="record" key={run.runId} onClick={() => showRun(run.runId)}>
            <div>
              <strong>
                {time(run.startedAt)} · V{run.revision}
              </strong>
              <small>
                {triggerLabel(run.trigger)} ·{' '}
                {run.targetChecked ? '命中 ' + run.hitCount + ' 项' : '目标未验证'}
              </small>
            </div>
            <span className={run.status === 'SUCCEEDED' ? 'good' : 'warn'}>
              {label(run.status)}
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
      </section>
      {versions && <Versions task={task} close={() => viewVersions(false)} />}
      {consent && (
        <Authorization
          task={task}
          consent={consent}
          close={() => authorize(undefined)}
          started={onStart}
        />
      )}
      {history && (
        <RunDetail
          run={history}
          close={() => setHistory(undefined)}
          reviewed={() => {
            refresh()
            onStart({ ...history, status: 'REVIEWED' })
            void message.success('已解除未决状态')
          }}
        />
      )}
    </div>
  )
}
