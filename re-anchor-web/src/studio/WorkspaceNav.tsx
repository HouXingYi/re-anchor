import { CallHistory } from './CallHistory'
import { Button, Select } from 'antd'
import { Library, Layers3, MousePointer2, ShieldCheck, ListChecks, Settings2 } from 'lucide-react'

import type { Environment } from '../contracts'
import { useStudio } from '../shared/hooks'
const views = [
  { id: 'browse', text: '浏览与采集', Icon: MousePointer2 },
  { id: 'policies', text: '访问策略', Icon: ShieldCheck },
  { id: 'healing', text: '自愈待办', Icon: ListChecks },
  { id: 'testing', text: '测试实验室', Icon: Library },
] as const
export function Logo() {
  return (
    <div className="brand">
      <img src="./re-anchor.png" alt="" width="35" height="35" />
      Re:Anchor
    </div>
  )
}

interface Props {
  queue: number
  envs: Environment[]
  onManage: () => void
  onSelect: (id: string) => void
  onSelecting: (open: boolean) => void
}

export function Navigation({ queue, envs, onManage, onSelect, onSelecting }: Props) {
  const { workspace, busy, switchTo, env } = useStudio()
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
            {id === 'healing' && queue > 0 && <sup>{queue}</sup>}
          </button>
        ))}
      </nav>
      <div className="nav-tools">
        <CallHistory />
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
