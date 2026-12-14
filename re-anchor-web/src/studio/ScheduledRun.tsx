import { Button } from 'antd'

import type { Environment, Task, Run } from '../contracts'
import { isActive } from '../replay/runState'
import { useStudio } from '../shared/hooks'
import { RunControls } from '../replay/RunControls'

interface Props {
  progress: Run
  scheduled?: Task
  runEnv?: Environment
  close: () => void
}

export function ScheduledRun({ progress, scheduled, runEnv, close }: Props) {
  const { env } = useStudio()
  return (
    <div className="panel-body">
      <header className="panel-title">
        <h2>定时检查</h2>
        <span className="badge">{runEnv?.name || progress.envId}</span>
      </header>
      <section className="unit">
        <h3>
          {scheduled?.id === progress.taskId ? scheduled.name : '跨环境任务'} · V{progress.revision}
        </h3>
        <p className="note">当前正在查看其他环境的定时记录，浏览环境仍为「{env.name}」。</p>
        <strong>
          {progress.stepNo || 0} / {progress.total || 0} 步 · {progress.message}
        </strong>
        {isActive(progress) ? (
          <RunControls run={progress} compact />
        ) : (
          <Button onClick={close}>返回当前环境</Button>
        )}
      </section>
    </div>
  )
}
