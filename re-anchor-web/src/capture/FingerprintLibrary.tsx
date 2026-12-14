import { useState } from 'react'
import { Button } from 'antd'
import { ChevronRight, Fingerprint as FingerprintIcon, History, Shield } from 'lucide-react'

import type { Task } from '../contracts'
import { label } from '../presentation'
import { useStudio } from '../shared/hooks'
import { Heading, Sheet, Success } from '../shared/components'
import { TaskPicker, Bundle } from '../shared/TaskSummary'

import type { useBlocking } from './useRecording'
import { SaveSample } from './SaveSample'

type Props = {
  recording: boolean
  hasTarget: boolean
  pending: boolean
  blocking: ReturnType<typeof useBlocking>
  toggleBlocking: () => void
  revise: (task: Task) => void
}

export function FingerprintLibrary({
  recording,
  hasTarget,
  pending,
  blocking,
  toggleBlocking,
  revise,
}: Props) {
  const { task, env, switchTo } = useStudio()
  const { enabled: shield, report: shieldReport } = blocking
  const [dialog, setDialog] = useState<'bundle' | 'snapshot' | null>(null)
  const editing = recording || hasTarget
  return (
    <>
      <section className="unit">
        <Heading
          extra={
            <span className="subtle">
              {env.name} · {task ? '已保存' : '暂无任务'}
            </span>
          }
        >
          <FingerprintIcon size={16} />
          指纹库
        </Heading>
        <TaskPicker />
        {task && (
          <>
            <p className="wrap">{task.fingerprint.intent}</p>
            <div className="actions">
              <Button size="small" icon={<History size={14} />} onClick={() => setDialog('bundle')}>
                查看指纹
              </Button>
              <Button
                size="small"
                disabled={editing || pending}
                type={shield ? 'primary' : 'default'}
                icon={<Shield size={14} />}
                onClick={toggleBlocking}
              >
                {shield ? '关闭屏蔽' : '体验屏蔽'}
              </Button>
              <Button size="small" disabled={editing} onClick={() => setDialog('snapshot')}>
                保存现场
              </Button>
              <Button size="small" disabled={editing || shield} onClick={() => revise(task)}>
                修订
              </Button>
            </div>
            {shield && (
              <Success>
                实时屏蔽已开启。
                {shieldReport
                  ? label(shieldReport.decision) + ' · 当前 ' + shieldReport.count + ' 项。'
                  : '等待目标出现。'}
                可重新展开区域检查。
              </Success>
            )}
            <button className="link" disabled={recording} onClick={() => switchTo('replay')}>
              进入回放与自愈
              <ChevronRight size={14} />
            </button>
          </>
        )}
      </section>
      {dialog === 'bundle' && task && (
        <Sheet title={task.name + ' · V' + task.activeRev} close={() => setDialog(null)}>
          <Bundle fp={task.fingerprint} task={task} />
        </Sheet>
      )}
      {dialog === 'snapshot' && task && <SaveSample task={task} close={() => setDialog(null)} />}
    </>
  )
}
