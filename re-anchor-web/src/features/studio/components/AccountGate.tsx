/**
 * 本文件职责：作为工作台最外层的账号身份门禁，负责自动恢复会话、渲染昵称登录表单及处理会话失效/退出切换。
 * 在界面/业务链路中的位置：由 src/main.tsx 直接挂载；只有完成账号登录后才会渲染 Studio 工作台并加载对应环境与 AI 能力。
 */

import { useEffect, useRef, useState } from 'react'
import { App, Button, Input, Spin } from 'antd'
import { ArrowRight, Info, WifiOff } from 'lucide-react'
import { fault, invoke } from '../../../lib/bridge'
import { useWire } from '../../../shared/hooks/useStudio'
import { currentAccount, login, type Account } from '../services/account'
import { Studio } from '../Studio'
import { Logo } from './WorkspaceNav'

/**
 * 账号门禁根组件。
 *
 * 三态视图流转：
 * - `account === undefined`：启动恢复中（显示加载态或恢复失败后的重试/退出界面）；
 * - `account === null`：未登录状态（展示无密码昵称登录卡片）；
 * - `account` 有值：已登录状态（以 `account.id` 为 key 隔离挂载 Ant Design App 与 Studio，确保切号彻底重置子树状态）。
 */
export function AccountGate() {
  // 只有在完成登录后才挂载工作台与 AI 能力查询，避免未登录时误触发业务接口
  const [account, setAccount] = useState<Account | null>()
  const [problem, report] = useState('')
  const [pending, wait] = useState(false)
  const [name, edit] = useState('')
  // 异步请求序号：用于拦截过期请求，或在收到 account.expired 广播后丢弃在途登录/恢复回调
  const sequence = useRef(0)

  // 监听宿主推送的登录失效通知，立即失效所有在途请求并退回登录页
  useWire('account.expired', () => {
    sequence.current++
    setAccount(null)
    edit('')
    wait(false)
    report('登录已失效，请重新输入昵称。')
  })

  /**
   * 统一执行账号状态变更请求（恢复会话、昵称登录或退出登录），通过序号 ticket 防护竞态覆盖。
   *
   * @param request 返回最新账号对象（或 null）的异步操作
   */
  async function enter(request: () => Promise<Account | null>) {
    const ticket = ++sequence.current
    report('')
    wait(true)
    try {
      const user = await request()
      if (sequence.current !== ticket) return
      edit('')
      setAccount(user)
    } catch (error) {
      if (sequence.current !== ticket) return
      // 若当前已处于工作台内（例如退出登录失败），向上抛出以便交由工作台内全局 message 提示而不丢失当前页面
      if (account) throw error
      report(fault(error))
    } finally {
      if (sequence.current === ticket) wait(false)
    }
  }

  // 首次挂载时尝试恢复桌面宿主保存的当前账号
  useEffect(() => {
    if (account === undefined) void enter(currentAccount)
    return () => {
      sequence.current++
    }
  }, [])

  /** 通知桌面宿主注销当前账号会话，并返回 null 使门禁切回登录页。 */
  async function signOut() {
    await invoke('account.logout')
    return null
  }

  if (account)
    return (
      <App key={account.id}>
        <Studio name={account.name} logout={() => enter(signOut)} />
      </App>
    )
  if (account === undefined)
    return (
      <main className="launch">
        <Logo />
        {!problem ? (
          <Spin />
        ) : (
          <>
            <WifiOff />
            <h2>暂时无法恢复登录</h2>
            <p role="alert">{problem}</p>
            <div className="actions">
              <Button type="primary" onClick={() => void enter(currentAccount)}>
                重新连接
              </Button>
              <Button onClick={() => void enter(signOut)}>退出登录</Button>
            </div>
          </>
        )}
      </main>
    )

  return (
    <main className="sign-in">
      <form
        className="sign-in-card"
        aria-labelledby="login-title"
        onSubmit={(event) => {
          event.preventDefault()
          if (!pending) void enter(() => login(name))
        }}
      >
        <Logo />
        <h1 id="login-title">登录工作台</h1>
        <p>新昵称会自动创建账号。下次输入相同昵称即可继续。</p>
        <label htmlFor="nickname">昵称</label>
        <Input
          id="nickname"
          data-testid="login-name"
          size="large"
          autoFocus
          autoComplete="off"
          placeholder="输入 1 至 32 个字符"
          value={name}
          disabled={pending}
          aria-describedby="login-help"
          onChange={(e) => {
            report('')
            edit(e.target.value)
          }}
        />
        {problem && (
          <p className="bad" role="alert">
            {problem}
          </p>
        )}
        <Button
          data-testid="login-submit"
          type="primary"
          size="large"
          block
          htmlType="submit"
          loading={pending}
          disabled={!name.trim()}
        >
          进入工作台 <ArrowRight size={16} />
        </Button>
        <div id="login-help">
          <Info size={15} />
          <div>
            <p>登录无需密码，知道昵称的人也能进入该账号。</p>
            <p>升级前的数据保留在「本地用户」名下。</p>
          </div>
        </div>
      </form>
    </main>
  )
}
