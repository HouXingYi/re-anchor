import { useEffect, useRef, useState } from 'react'
import { App, Button, Input, Spin } from 'antd'
import { ArrowRight, Info, WifiOff } from 'lucide-react'
import { fault, invoke } from '../bridge'
import { useWire } from '../shared/hooks'
import { currentAccount, login, type Account } from './account'
import { Studio } from './Studio'
import { Logo } from './WorkspaceNav'

export function AccountGate() {
  // Only mount the workbench (and its environment/AI requests) after sign-in.
  const [account, setAccount] = useState<Account | null>()
  const [problem, report] = useState('')
  const [pending, wait] = useState(false)
  const [name, edit] = useState('')
  const sequence = useRef(0)
  useWire('account.expired', () => {
    sequence.current++
    setAccount(null)
    edit('')
    wait(false)
    report('登录已失效，请重新输入昵称。')
  })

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
      // A failed sign-out stays in the current workbench and uses its error message.
      if (account) throw error
      report(fault(error))
    } finally {
      if (sequence.current === ticket) wait(false)
    }
  }
  useEffect(() => {
    if (account === undefined) void enter(currentAccount)
    return () => {
      sequence.current++
    }
  }, [])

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
