import { useState } from 'react'
import { CallHistory } from './CallHistory'
import { App, Button, Select } from 'antd'
import {
  Library,
  Layers3,
  MousePointer2,
  ShieldCheck,
  ListChecks,
  Settings2,
  LogOut,
  CircleUserRound,
} from 'lucide-react'

import type { Environment } from '../contracts'
import { useStudio } from '../shared/hooks'
import { Sheet } from '../shared/components'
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
  name: string
  signingOut: boolean
  logout: () => void
  queue: number
  envs: Environment[]
  onManage: () => void
  onSelect: (id: string) => void
  onSelecting: (open: boolean) => void
  onHome: () => void
}

export function Navigation({
  name,
  signingOut,
  logout,
  queue,
  envs,
  onManage,
  onSelect,
  onSelecting,
  onHome,
}: Props) {
  const { workspace, busy, switchTo, env, activeDialog } = useStudio()
  const [confirm, showConfirm] = useState(false)
  const { message } = App.useApp()
  const busyHint =
    workspace === 'browse'
      ? '请先结束当前操作，并保存或放弃草稿，再切换账号。'
      : '请先结束当前操作，再切换账号。'
  return (
    <header className="nav">
      <button
        type="button"
        className="brand-home"
        aria-label="Re:Anchor 起始页"
        disabled={busy || activeDialog}
        onClick={onHome}
      >
        <Logo />
      </button>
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
        <button
          className="account-menu"
          data-testid="account-menu"
          aria-label={name + '，退出登录或切换账号'}
          title={busy ? busyHint : name + ' · 退出登录或切换账号'}
          aria-disabled={busy}
          onClick={() => {
            if (busy) void message.info({ key: 'account-busy', content: busyHint })
            else showConfirm(true)
          }}
        >
          <CircleUserRound size={18} />
          <bdi>{name}</bdi>
          <LogOut size={14} />
        </button>
        {confirm && (
          <Sheet
            title="退出当前账号？"
            width={420}
            locked={signingOut}
            close={() => showConfirm(false)}
          >
            <p>
              退出「<bdi>{name}</bdi>
              」后将关闭当前网页，未提交的内容不会保留。你可以输入其他昵称切换账号。
            </p>
            <div className="actions end">
              <Button disabled={signingOut} onClick={() => showConfirm(false)}>
                取消
              </Button>
              <Button
                data-testid="logout-confirm"
                type="primary"
                loading={signingOut}
                disabled={busy && !signingOut}
                onClick={logout}
              >
                退出登录
              </Button>
            </div>
          </Sheet>
        )}
      </div>
    </header>
  )
}
