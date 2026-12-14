import { Button, Select } from 'antd'
import {
  Anchor,
  CircleAlert,
  Library,
  Layers3,
  MousePointer2,
  PlayCircle,
  Settings2,
} from 'lucide-react'

import type { Environment } from '../contracts'
import { label } from '../presentation'
import { useStudio } from '../shared/hooks'
import { standalone } from '../bridge'

import type { PendingRun } from './useRunEvents'

const views = [
  { id: 'browse', text: '浏览与采集', Icon: MousePointer2 },
  { id: 'replay', text: '回放与自愈', Icon: PlayCircle },
  { id: 'testing', text: '测试用例集', Icon: Library },
] as const
export function Logo() {
  return (
    <div className="brand">
      <span>
        <Anchor size={21} strokeWidth={2.2} />
      </span>
      Re:Anchor
    </div>
  )
}

interface Props {
  queue: PendingRun[]
  envs: Environment[]
  onManage: () => void
  onSelect: (id: string) => void
  onSelecting: (open: boolean) => void
}

export function Navigation({ queue, envs, onManage, onSelect, onSelecting }: Props) {
  const { workspace, busy, switchTo, env } = useStudio()
  const pendingTitle = queue
    .map((item) => {
      const environment = envs.find((e) => e.id === item.envId)?.name || ''
      return [environment, item.name, label(item.blockedReason || 'PENDING')].join(' · ')
    })
    .join('\n')
  return (
    <header className="nav">
      <Logo />
      <nav aria-label="工作区">
        {views.map(({ id, text, Icon }) => (
          <button
            type="button"
            aria-pressed={workspace === id}
            key={id}
            disabled={busy && workspace !== id}
            onClick={() => switchTo(id)}
          >
            <Icon size={17} />
            {text}
            {id === 'replay' && queue.length > 0 && <sup title={pendingTitle}>{queue.length}</sup>}
          </button>
        ))}
      </nav>
      <div className="nav-tools">
        {standalone && (
          <span className="demo-label">
            <CircleAlert size={13} />
            本地演示
          </span>
        )}
        <Select
          prefix={<Layers3 size={15} />}
          value={env.id}
          aria-label="浏览器环境"
          className="environment"
          onOpenChange={onSelecting}
          disabled={busy}
          options={envs.map((e) => ({ label: e.name, value: e.id }))}
          onChange={onSelect}
        />
        <Button
          type="text"
          title="管理浏览器环境"
          aria-label="管理浏览器环境"
          disabled={busy}
          icon={<Settings2 size={17} />}
          onClick={onManage}
        />
      </div>
    </header>
  )
}
