import { useState } from 'react'
import { Button, Checkbox } from 'antd'

import type { Run } from '../contracts'
import { time, label } from '../presentation'
import { useAction } from '../shared/hooks'
import { Sheet } from '../shared/components'
import { invoke } from '../bridge'

import { isActive } from './runState'

export function Outcome({ run }: { run: Run }) {
  const obs = run.observation
  const checked = run.targetChecked ?? run.hitCount != null
  const decision = obs?.decision || run.decision
  return (
    <div
      className={
        'note ' + (run.status === 'SUCCEEDED' ? 'positive' : isActive(run) ? '' : 'caution')
      }
    >
      <div>
        <strong>
          {checked ? '目标命中 ' + (run.hitCount ?? obs?.count ?? '—') + ' 项' : '最终目标未验证'}
        </strong>
        {checked && (
          <p>
            {label(decision)}
            {obs?.source && obs.source !== 'none' && ' · ' + label(obs.source)}
          </p>
        )}
        {obs?.source === 'local' && <p>原定位条件发生变化，已通过其他特征还原，保留原版本。</p>}
        {decision === 'empty' && <p>明确空态，无正样本，保留原基准。</p>}
        {run.message && <p>{run.message}</p>}
        {run.reasonCode && <p>{label(run.reasonCode)}</p>}
        {!!obs?.missingUnits?.length && <p>漏选对象 · {obs.missingUnits.join('、')}</p>}
        {!!obs?.items?.length && <p>{obs.items.slice(0, 15).join('、')}</p>}
      </div>
    </div>
  )
}

export function RunDetail({
  run,
  close,
  reviewed,
}: {
  run: Run
  close: () => void
  reviewed: () => void
}) {
  const { perform, pending } = useAction()
  const [agreed, agree] = useState(false)
  return (
    <Sheet title="运行记录" close={close} locked={pending} width={580}>
      <div className="line">
        <strong>
          V{run.revision} · {triggerLabel(run.trigger)} · {label(run.status)}
        </strong>
        <small>{time(run.startedAt)}</small>
      </div>
      <Outcome run={run} />
      {run.steps?.map((step, i) => {
        const row = run.stepEvents?.find((e) => e.stepNo === i + 1)
        const events = row?.events
        const elapsed = events?.length
          ? +new Date(events[events.length - 1].at) - +new Date(events[0].at)
          : NaN
        return (
          <div className="line" key={i}>
            <span>
              {i + 1}. {step.intent}
            </span>
            <small>
              {row ? label(row.status) : run.stepNo === i + 1 ? '停止' : '未执行'}
              {Number.isFinite(elapsed) && ' · ' + elapsed + ' ms'}
            </small>
          </div>
        )
      })}
      {run.observation && (
        <details>
          <summary>核对原始证据</summary>
          <pre>{JSON.stringify(run.observation, null, 2)}</pre>
        </details>
      )}
      {run.status === 'OUTCOME_UNKNOWN' && (
        <>
          <p className="note caution">上次操作可能已经发生。请先核实网站数据，避免重复提交。</p>
          <Checkbox checked={agreed} onChange={(e) => agree(e.target.checked)}>
            我已人工核实结果，解除执行锁
          </Checkbox>
          <Button
            type="primary"
            loading={pending}
            disabled={!agreed}
            onClick={() =>
              perform(async () => {
                await invoke('replay.review', { runId: run.runId, confirmed: true })
                reviewed()
                close()
              })
            }
          >
            确认复核
          </Button>
        </>
      )}
    </Sheet>
  )
}

export function triggerLabel(trigger?: string) {
  return trigger === 'schedule' ? '定时' : trigger === 'validation' ? '修复验证' : '手动'
}
