import { useState } from 'react'
import { Button, Checkbox } from 'antd'

import type { Repair } from '../contracts'
import { useAction, useStudio } from '../shared/hooks'
import { Heading, Sheet } from '../shared/components'
import { Bundle } from '../shared/TaskSummary'
import { api } from '../bridge'

interface Props {
  repair: Repair
  locked: boolean
  taskId: string
  refresh: () => void
  showRun: (id: string) => void
  authorize: (item: Repair) => void
}

export function RepairReview({ repair, locked, taskId, refresh, showRun, authorize }: Props) {
  const { busy, reload } = useStudio()
  const { perform, pending } = useAction()
  const [approving, setApproving] = useState(false)
  const [confirmed, confirm] = useState(false)
  async function decide(decision: 'accept' | 'reject') {
    if (decision === 'accept' && (!confirmed || repair.status !== 'VERIFIED')) return
    await perform(
      async () => {
        await api('/repairs/' + repair.id + '/decisions', 'POST', { decision, confirmed: true })
        setApproving(false)
        await reload(taskId)
        refresh()
      },
      decision === 'accept' ? '已发布新版本' : '已拒绝，保留原版本',
    )
  }
  return (
    <>
      <section className="unit">
        <Heading
          extra={
            <span className="badge">
              {repair.status === 'VERIFIED'
                ? '验证通过'
                : repair.status === 'PENDING'
                  ? '待验证'
                  : '验证中'}
            </span>
          }
        >
          L2 修复候选
        </Heading>
        <p>
          {repair.positionKey === 'target' ? '最终目标' : repair.positionKey} ·{' '}
          <code>{repair.fingerprint.target.css.join(', ')}</code>
        </p>
        <div className="actions">
          <Button danger disabled={busy || pending || locked} onClick={() => decide('reject')}>
            拒绝
          </Button>
          {repair.proofRunId && (
            <Button onClick={() => showRun(repair.proofRunId!)}>查看验证</Button>
          )}
          <Button
            className="flex"
            type="primary"
            disabled={busy || pending || locked || repair.status === 'VALIDATING'}
            onClick={() => {
              if (repair.status === 'VERIFIED') {
                confirm(false)
                setApproving(true)
              } else authorize(repair)
            }}
          >
            {repair.status === 'VERIFIED' ? '审核新版本' : '授权验证'}
          </Button>
        </div>
      </section>

      {approving && (
        <Sheet title="审核已验证的修复" close={() => setApproving(false)} locked={pending}>
          <p>
            V{repair.baseRevision} ·{' '}
            {repair.positionKey === 'target' ? '最终目标' : repair.positionKey}
          </p>
          <Bundle fp={repair.fingerprint} />
          <details>
            <summary>改动详情</summary>
            <pre>{JSON.stringify(repair.diff, null, 2)}</pre>
          </details>
          <Checkbox checked={confirmed} onChange={(e) => confirm(e.target.checked)}>
            已核对差异和验证结果，允许更新生效版本
          </Checkbox>
          <Button
            type="primary"
            disabled={!confirmed || busy}
            loading={pending}
            onClick={() => decide('accept')}
          >
            确认发布新版本
          </Button>
        </Sheet>
      )}
    </>
  )
}
