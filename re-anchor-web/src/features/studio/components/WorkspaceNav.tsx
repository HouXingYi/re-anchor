/**
 * 本文件职责：渲染工作台品牌标识（Logo）与顶部主导航栏（工作区切换、返回起始页、当前账号退出确认弹窗）。
 * 在界面/业务链路中的位置：固定于 Studio 界面最顶部，贯穿「浏览与采集」与「访问策略」两个核心工作区。
 */

import { useState } from 'react'
import { App, Button } from 'antd'
import { MousePointer2, ShieldCheck, LogOut, CircleUserRound } from 'lucide-react'

import { useStudio } from '../../../shared/hooks/useStudio'
import { Sheet } from '../../../shared/components/Primitives'

/** 顶部主工作区导航项定义。 */
const views = [
  { id: 'browse', text: '浏览与采集', Icon: MousePointer2 },
  { id: 'policies', text: '访问策略', Icon: ShieldCheck },
] as const

/** Re:Anchor 品牌图标与名称组合，复用于启动页、登录页与顶部导航栏。 */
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
  onHome: () => void
  homeBusy?: boolean
  hasDraft: boolean
}

/**
 * 工作台顶部导航栏组件。
 * 当采集存在未保存草稿或正在执行关键操作（busy）时，会禁止切换工作区或弹出退出确认并给出明确提示。
 *
 * @param props.name 当前登录账号昵称
 * @param props.signingOut 是否正在执行退出登录请求
 * @param props.logout 确认退出登录回调
 * @param props.onHome 点击左上角品牌标识返回起始页回调
 */
export function Navigation({ name, signingOut, logout, onHome, homeBusy, hasDraft }: Props) {
  const { workspace, busy: workspaceBusy, switchTo, activeDialog } = useStudio()
  const busy = workspaceBusy || hasDraft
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
        disabled={(homeBusy ?? busy) || activeDialog}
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
            disabled={workspaceBusy && workspace !== id}
            onClick={() => switchTo(id)}
          >
            <Icon size={17} />
            {text}
          </button>
        ))}
      </nav>
      <div className="nav-tools">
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
