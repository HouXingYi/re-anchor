import { useState, useEffect } from 'react'
import { Button, Input, Checkbox, Select, InputNumber } from 'antd'
import { AlertTriangle, CalendarClock, ShieldCheck } from 'lucide-react'

import { ask } from '../agentJobs'
import type { Risk, Schedule, Task, Run, AIResult } from '../contracts'
import { riskLabels } from '../presentation'
import { maskText } from '../privacy'
import { useAction, useStudio } from '../shared/hooks'
import { Mode, Sheet } from '../shared/components'
import { fault } from '../bridge'

import { periods, reviewRisks, startAuthorizedRun, type Consent } from './consent'

export function Authorization({
  task,
  consent,
  close,
  started,
}: {
  task: Task
  consent: Consent
  close: () => void
  started: (run: Run) => void
}) {
  const { env, reload, busy, mode } = useStudio()
  const { perform, pending, message } = useAction()
  const [cadence, setCadence] = useState<Schedule['cadence']>(task.schedule?.cadence || 'monthly')
  const [days, setDays] = useState(task.schedule?.days || 2)
  const [anchor, setAnchor] = useState('')
  const [agreed, agree] = useState(false)
  const [assessment, setAssessment] = useState<AIResult>()
  const [warning, setWarning] = useState('')
  const [corrections, correct] = useState<Record<number, Risk>>({})
  const [evaluating, evaluate] = useState(task.steps.length > 0)
  const recurring = consent === 'schedule'
  const repair = typeof consent === 'object' ? consent : undefined
  useEffect(() => {
    if (!task.steps.length) return
    const ctl = new AbortController()
    ask(
      'assessPath',
      {
        steps: task.steps.map((s) => ({
          action: s.action,
          intent: maskText(s.intent || s.action),
        })),
      },
      { signal: ctl.signal },
    )
      .then((result) => {
        if (!ctl.signal.aborted) setAssessment(result)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setWarning('无法获取风险建议。请逐项人工审查。' + fault(e))
      })
      .finally(() => {
        if (!ctl.signal.aborted) evaluate(false)
      })
    return () => ctl.abort()
  }, [task.id, task.activeRev])

  const risks = reviewRisks(task.steps, assessment, corrections)
  async function authorize() {
    if (!agreed || evaluating || busy) return
    const run = await startAuthorizedRun({
      task,
      envId: env.id,
      consent,
      risks,
      schedule: { cadence, days, anchor },
    })
    if (run) started(run)
    else {
      await reload()
      void message.success('已启用定时检查')
    }
    close()
  }
  return (
    <Sheet
      title={recurring ? '授权定时检查' : repair ? '授权验证修复候选' : '授权本次复验'}
      close={close}
      locked={pending}
      width={620}
    >
      <div className="line">
        <strong>
          {task.name} · V{task.activeRev}
        </strong>
        <span className="badge">{env.name}</span>
      </div>
      <p className="muted wrap">起点 · {task.startUrl}</p>
      {recurring && (
        <>
          <div className="actions">
            <Select
              className="flex"
              aria-label="检查周期"
              value={cadence}
              options={Object.entries(periods).map(([value, label]) => ({ value, label }))}
              onChange={(v) => {
                setCadence(v)
                agree(false)
              }}
            />
            {cadence === 'custom' && (
              <InputNumber
                aria-label="间隔天数"
                min={1}
                max={3650}
                precision={0}
                value={days}
                addonAfter="天"
                onChange={(v) => {
                  setDays(v || 1)
                  agree(false)
                }}
              />
            )}
          </div>
          <label>
            首次执行时间（北京时间，可选）
            <Input
              type="datetime-local"
              value={anchor}
              onChange={(e) => {
                setAnchor(e.target.value)
                agree(false)
              }}
            />
          </label>
          <p className="muted">
            留空将在一个周期后首次检查。到期后只在回放区运行，错过多个周期仅补一次。
          </p>
        </>
      )}
      {repair && (
        <div className="note caution">
          验证新定位条件 · {repair.positionKey === 'target' ? '最终目标' : repair.positionKey} ·{' '}
          <code>{repair.fingerprint.target.css.join(', ')}</code>
        </div>
      )}
      <div className="line">
        <h3>操作清单 · {task.steps.length} 步</h3>
        <Mode value={assessment?.mode || mode} />
      </div>
      {evaluating && <p className="muted">正在分析操作风险…</p>}
      {warning && <div className="note caution">{warning}</div>}
      <div className="risk-list">
        {task.steps.map((step, i) => (
          <div className="risk-row" key={i}>
            <div>
              <strong>
                {i + 1}. {step.intent || step.action}
              </strong>
              {risks[i].reason && <p className="muted">{risks[i].reason}</p>}
              <details>
                <summary>核对操作参数</summary>
                <pre>{JSON.stringify(step, null, 2)}</pre>
              </details>
            </div>
            <Select
              size="small"
              aria-label={'第 ' + (i + 1) + ' 步风险'}
              value={risks[i].risk}
              disabled={evaluating}
              status={risks[i].risk === 'read' ? '' : 'warning'}
              options={Object.entries(riskLabels).map(([value, label]) => ({ value, label }))}
              onChange={(v) => {
                correct({ ...corrections, [i]: v })
                agree(false)
              }}
            />
          </div>
        ))}
      </div>
      <div className="block-intent">
        <ShieldCheck size={17} />
        仅验证目标，不点击 · {task.fingerprint.intent}
      </div>
      {risks.some((r) => r.risk !== 'read') && (
        <div className="note caution">
          <AlertTriangle size={16} />
          路径包含可能提交或影响不明的操作。执行后可能改变网站数据，请核实后授权。
        </div>
      )}
      <Checkbox disabled={evaluating} checked={agreed} onChange={(e) => agree(e.target.checked)}>
        我已核对操作、参数及风险，允许
        {recurring ? '按此周期重复执行，直至我撤销授权' : '仅执行本次路径'}
      </Checkbox>
      <div className="actions end">
        <Button disabled={pending} onClick={close}>
          取消
        </Button>
        <Button
          type="primary"
          icon={recurring ? <CalendarClock size={16} /> : <ShieldCheck size={16} />}
          disabled={busy || !agreed || evaluating}
          loading={pending}
          onClick={() => perform(authorize)}
        >
          {recurring ? '授权并启用' : '授权并开始'}
        </Button>
      </div>
    </Sheet>
  )
}
