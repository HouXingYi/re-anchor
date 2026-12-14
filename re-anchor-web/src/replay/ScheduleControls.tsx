import { Button } from 'antd'
import { CalendarClock } from 'lucide-react'

import type { Task } from '../contracts'
import { time } from '../presentation'
import { useAction, useStudio } from '../shared/hooks'
import { Heading } from '../shared/components'
import { api, standalone } from '../bridge'

import { periods } from './consent'

export function ScheduleControls({
  task,
  onConfigure,
  locked,
}: {
  task: Task
  onConfigure: () => void
  locked: boolean
}) {
  const { reload, busy } = useStudio()
  const { perform, pending } = useAction()
  const current = task.schedule
  const grant = task.grants?.find((item) => item.mode === 'schedule' && item.state === 'ACTIVE')
  async function disable() {
    if (grant) await api('/grants/' + grant.id + '/revoke', 'POST', {})
    await api('/tasks/' + task.id + '/schedule', 'PUT', { enabled: false })
    await reload()
  }
  return (
    <section className="unit">
      <Heading
        extra={
          <span className="subtle">{current?.enabled ? periods[current.cadence] : '未启用'}</span>
        }
      >
        <CalendarClock size={16} />
        定时检查
      </Heading>
      {current?.enabled && (
        <p className="muted">
          下次执行 · {time(current.nextAt)}
          {!grant && ' · 路径未授权'}
        </p>
      )}
      <p className="muted">
        {standalone
          ? '本地演示仅预览配置，不执行定时任务。'
          : '仅在回放区自动检查。其他工作区到期只提醒。'}
      </p>
      <div className="actions">
        <Button size="small" disabled={busy || pending || locked} onClick={onConfigure}>
          {current?.enabled ? '调整并重新授权' : '设置定时检查'}
        </Button>
        {(current?.enabled || grant) && (
          <Button
            size="small"
            danger
            disabled={busy || pending || locked}
            onClick={() => perform(disable, '已关闭检查并撤销定时授权')}
          >
            关闭并撤权
          </Button>
        )}
      </div>
    </section>
  )
}
