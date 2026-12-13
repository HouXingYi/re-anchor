import { useEffect, useState } from 'react'
import { Button, Checkbox, Progress, Select } from 'antd'
import { CalendarClock, ChevronRight, History, Pause, Play, RotateCcw, Square, Workflow } from 'lucide-react'
import { api, invoke, fault, standalone } from './bridge'
import { Bundle, EmptyTask, Heading, Sheet, StepList, TaskPicker, useAction, useStudio } from './shared'
import { isActive, label, time } from './model'
import type { Repair, Revision, Run, Task } from './model'
import { Authorization, periods } from './Authorization'
import type { Consent } from './Authorization'
import { RepairEditor } from './RepairEditor'

function Versions({ task, close }: { task: Task; close: () => void }) {
  const [versions, setVersions] = useState<Revision[]>([task])
  const [selected, choose] = useState(task.activeRev)
  const [agreed, agree] = useState(false)
  const { reload, busy } = useStudio()
  const { pending, perform, message } = useAction()
  useEffect(() => {
    api<Revision[]>('/tasks/' + task.id + '/revisions').then(setVersions).catch(e => message.error(fault(e)))
  }, [task.id, task.activeRev])
  const rev = versions.find(item => item.revision === selected) || task
  return <Sheet title="指纹版本" close={close} locked={pending} width={600}>
    <Select aria-label="查看版本" className="full" value={selected} options={versions.map(v => ({
      value: v.revision, label: 'V' + v.revision + (v.revision === task.activeRev ? ' · 当前' : '') + ' · ' + time(v.confirmedAt),
    }))} onChange={v => { choose(v); agree(false) }}/>
    <Bundle fp={rev.fingerprint} task={{ ...task, ...rev }}/>
    {selected !== task.activeRev && <>
      <p className="note caution">将基于 V{selected} 生成新版本。路径改变后，定时授权会失效。</p>
      <Checkbox checked={agreed} onChange={e => agree(e.target.checked)}>已核对版本、意图及路径</Checkbox>
      <Button loading={pending} disabled={!agreed || busy} icon={<RotateCcw size={15}/>} onClick={() => perform(async () => {
        await api('/tasks/' + task.id + '/rollback', 'POST', { expectedRev: task.activeRev, revision: selected, confirmed: true })
        await reload(task.id)
        close()
      }, '已回退并保留历史版本')}>回退到 V{selected}</Button>
    </>}
  </Sheet>
}
function Outcome({ run }: { run: Run }) {
  const obs = run.observation
  const checked = run.targetChecked ?? run.hitCount != null
  const decision = obs?.decision || run.decision
  return <div className={'note ' + (run.status === 'SUCCEEDED' ? 'positive' : isActive(run) ? '' : 'caution')}><div>
    <strong>{checked ? '目标命中 ' + (run.hitCount ?? obs?.count ?? '—') + ' 项' : '最终目标未验证'}</strong>
    {checked && <p>{label(decision)}{obs?.source && obs.source !== 'none' && ' · ' + label(obs.source)}</p>}
    {obs?.source === 'local' && <p>原定位条件发生变化，已通过其他特征还原，保留原版本。</p>}
    {decision === 'empty' && <p>明确空态，无正样本，保留原基准。</p>}
    {run.message && <p>{run.message}</p>}
    {run.reasonCode && <p>{label(run.reasonCode)}</p>}
    {!!obs?.missingUnits?.length && <p>漏选对象 · {obs.missingUnits.join('、')}</p>}
    {!!obs?.items?.length && <p>{obs.items.slice(0, 15).join('、')}</p>}
  </div></div>
}
function RunDetail({ run, close, reviewed }: { run: Run; close: () => void; reviewed: () => void }) {
  const { perform, pending } = useAction()
  const [agreed, agree] = useState(false)
  return <Sheet title="运行记录" close={close} locked={pending} width={580}>
    <div className="line"><strong>V{run.revision} · {triggerLabel(run.trigger)} · {label(run.status)}</strong><small>{time(run.startedAt)}</small></div>
    <Outcome run={run}/>
    {run.steps?.map((step, i) => {
      const row = run.stepEvents?.find(e => e.stepNo === i + 1)
      const events = row?.events
      const elapsed = events?.length ? +new Date(events[events.length - 1].at) - +new Date(events[0].at) : NaN
      return <div className="line" key={i}>
        <span>{i + 1}. {step.intent}</span><small>{row ? label(row.status) : run.stepNo === i + 1 ? '停止' : '未执行'}
          {Number.isFinite(elapsed) && ' · ' + elapsed + ' ms'}</small>
      </div>
    })}
    {run.observation && <details><summary>核对原始证据</summary><pre>{JSON.stringify(run.observation, null, 2)}</pre></details>}
    {run.status === 'OUTCOME_UNKNOWN' && <>
      <p className="note caution">上次操作可能已经发生。请先核实网站数据，避免重复提交。</p>
      <Checkbox checked={agreed} onChange={e => agree(e.target.checked)}>我已人工核实结果，解除执行锁</Checkbox>
      <Button type="primary" loading={pending} disabled={!agreed} onClick={() => perform(async () => {
        await invoke('replay.review', { runId: run.runId, confirmed: true })
        reviewed()
        close()
      })}>确认复核</Button>
    </>}
  </Sheet>
}

type Props = { progress?: Run; onStart: (run: Run) => void }
function triggerLabel(trigger?: string) {
  return trigger === 'schedule' ? '定时' : trigger === 'validation' ? '修复验证' : '手动'
}
export function Replay({ progress, onStart }: Props) {
  const { task } = useStudio()
  if (!task) return <EmptyTask/>
  return <ReplayTask key={task.id + ':' + task.activeRev} task={task}
    progress={progress?.taskId === task.id ? progress : undefined} onStart={onStart}/>
}
function ReplayTask({ task, progress, onStart }: Props & { task: Task }) {
  const { env, busy, reload } = useStudio()
  const { perform, message, pending } = useAction()
  const [runs, setRuns] = useState<Run[]>([])
  const [history, setHistory] = useState<Run>()
  const [versions, viewVersions] = useState(false)
  const [consent, authorize] = useState<Consent>()
  const [repairs, setRepairs] = useState<Repair[]>([])
  const [updating, setUpdating] = useState(0)
  const [approval, approve] = useState<Repair>()
  const [confirmed, confirm] = useState(false)
  const [error, setError] = useState('')
  const refresh = () => setUpdating(n => n + 1)
  useEffect(() => {
    if (isActive(progress)) return
    let active = true
    Promise.all([api<Run[]>('/runs?taskId=' + task.id), api<Repair[]>('/repairs?taskId=' + task.id)])
      .then(([records, queue]) => {
        if (active) { setRuns(records); setRepairs(queue); setError('') }
      }).catch(e => { if (active) setError(fault(e)) })
    return () => { active = false }
  }, [task.id, updating, progress?.runId, progress?.status])
  const showRun = (id: string) => perform(async () => setHistory(await api<Run>('/runs/' + id)))
  const latest = progress && (isActive(progress) || runs[0]?.runId !== progress.runId) ? progress : runs[0]
  const active = isActive(latest)
  const current = task.schedule
  const grant = task.grants?.find(g => g.mode === 'schedule' && g.state === 'ACTIVE')
  const open = repairs.filter(r => ['PENDING', 'VALIDATING', 'VERIFIED'].includes(r.status))
  function decide(item: Repair, decision: 'accept' | 'reject') {
    void perform(async () => {
      await api('/repairs/' + item.id + '/decisions', 'POST', { decision, confirmed: true })
      approve(undefined)
      await reload(task.id)
      refresh()
    }, decision === 'accept' ? '已发布新版本' : '已拒绝，保留原版本')
  }
  return <div className="panel-body">
    <header className="panel-title"><h2><Workflow size={18}/>任务复验</h2>
      <span className={'indicator ' + (active ? 'live' : '')}>{active ? label(latest?.status) : '就绪'}</span>
    </header>
    <section className="unit">
      <Heading extra={<button className="link" onClick={() => viewVersions(true)}><History size={14}/>版本记录</button>}>指纹任务</Heading>
      <TaskPicker/>
      <div className="block-intent">{task.fingerprint.intent}</div>
      <p className="muted wrap">{env.name} · {task.steps.length} 步 · {task.startUrl}</p>
      {!active && <Button type="primary" block icon={<Play size={15}/>} disabled={busy || pending || latest?.status === 'OUTCOME_UNKNOWN'} onClick={() => authorize('once')}>手动复验</Button>}
      {latest && <div className="line"><strong>{label(latest.status)} · {latest.stepNo || 0}/{latest.total ?? task.steps.length} 步</strong>
        <small>{triggerLabel(latest.trigger)} · V{latest.revision || task.activeRev}</small></div>}
      {active && latest && <>
        <Progress percent={(latest.stepNo || 0) / Math.max(1, latest.total || task.steps.length) * 100} showInfo={false} size="small"/>
        <div className="actions equal">
          <Button disabled={pending} icon={latest.status === 'PAUSED' ? <Play size={15}/> : <Pause size={15}/>}
            onClick={() => perform(() => invoke(latest.status === 'PAUSED' ? 'replay.resume' : 'replay.pause'))}>{latest.status === 'PAUSED' ? '继续' : '暂停'}</Button>
          <Button danger disabled={pending} icon={<Square size={14}/>} onClick={() => perform(() => invoke('replay.stop'))}>终止</Button>
        </div>
      </>}
      {latest && <Outcome run={latest}/>}
      {latest?.status === 'OUTCOME_UNKNOWN' && <Button danger onClick={() => showRun(latest.runId)}>核实未决操作</Button>}
      {active ? <StepList steps={task.steps} active={latest?.stepNo}/> :
        <details><summary>核对前置操作</summary><StepList steps={task.steps}/></details>}
    </section>
    {!active && latest?.status === 'FAILED' && latest.revision === task.activeRev && !open.length &&
      <RepairEditor key={latest.runId} run={latest} task={task} refresh={refresh}/>}
    {open.map(r => <section className="unit" key={r.id}>
      <Heading extra={<span className="badge">{r.status === 'VERIFIED' ? '验证通过' : r.status === 'PENDING' ? '待验证' : '验证中'}</span>}>L2 修复候选</Heading>
      <p>{r.positionKey === 'target' ? '最终目标' : r.positionKey} · <code>{r.fingerprint.target.css.join(', ')}</code></p>
      <div className="actions">
        <Button danger disabled={busy || pending} onClick={() => decide(r, 'reject')}>拒绝</Button>
        {r.proofRunId && <Button onClick={() => showRun(r.proofRunId!)}>查看验证</Button>}
        <Button className="flex" type="primary" disabled={busy || pending || r.status === 'VALIDATING'} onClick={() => {
          if (r.status === 'VERIFIED') { confirm(false); approve(r) } else authorize(r)
        }}>{r.status === 'VERIFIED' ? '审核新版本' : '授权验证'}</Button>
      </div>
    </section>)}
    <section className="unit">
      <Heading extra={<span className="subtle">{current?.enabled ? periods[current.cadence] : '未启用'}</span>}><CalendarClock size={16}/>定时检查</Heading>
      {current?.enabled && <p className="muted">下次执行 · {time(current.nextAt)}{!grant && ' · 路径未授权'}</p>}
      <p className="muted">{standalone ? '本地演示仅预览配置，不执行定时任务。' : '仅在回放区自动检查。其他工作区到期只提醒。'}</p>
      <div className="actions">
        <Button size="small" disabled={busy || pending} onClick={() => authorize('schedule')}>{current?.enabled ? '调整并重新授权' : '设置定时检查'}</Button>
        {(current?.enabled || grant) && <Button size="small" danger disabled={busy || pending} onClick={() => perform(async () => {
          if (grant) await api('/grants/' + grant.id + '/revoke', 'POST', {})
          await api('/tasks/' + task.id + '/schedule', 'PUT', { enabled: false })
          await reload()
        }, '已关闭检查并撤销定时授权')}>关闭并撤权</Button>}
      </div>
    </section>
    <section className="unit">
      <Heading extra={<button className="link" disabled={active} onClick={refresh}>刷新</button>}>运行历史</Heading>
      {error && <div className="note caution">{error}</div>}
      {!runs.length && !error && <p className="muted">尚无运行记录</p>}
      {runs.map(r => <button className="record" key={r.runId} onClick={() => showRun(r.runId)}>
        <div><strong>{time(r.startedAt)} · V{r.revision}</strong><small>{triggerLabel(r.trigger)} · {r.targetChecked ? '命中 ' + r.hitCount + ' 项' : '目标未验证'}</small></div>
        <span className={r.status === 'SUCCEEDED' ? 'good' : 'warn'}>{label(r.status)}</span><ChevronRight size={14}/>
      </button>)}
    </section>
    {versions && <Versions task={task} close={() => viewVersions(false)}/>}
    {consent && <Authorization task={task} consent={consent} close={() => authorize(undefined)} started={onStart}/>}
    {history && <RunDetail run={history} close={() => setHistory(undefined)} reviewed={() => {
      refresh(); onStart({ ...history, status: 'REVIEWED' }); void message.success('已解除未决状态')
    }}/>}
    {approval && <Sheet title="审核已验证的修复" close={() => approve(undefined)} locked={pending}>
      <p>V{approval.baseRevision} · {approval.positionKey === 'target' ? '最终目标' : approval.positionKey}</p>
      <Bundle fp={approval.fingerprint}/>
      <details><summary>改动详情</summary><pre>{JSON.stringify(approval.diff, null, 2)}</pre></details>
      <Checkbox checked={confirmed} onChange={e => confirm(e.target.checked)}>已核对差异和验证结果，允许更新生效版本</Checkbox>
      <Button type="primary" disabled={!confirmed || busy} loading={pending} onClick={() => decide(approval, 'accept')}>确认发布新版本</Button>
    </Sheet>}
  </div>
}
