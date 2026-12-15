import { useEffect, useState } from 'react'
import { App, Button, Spin } from 'antd'
import { WifiOff } from 'lucide-react'
import type { Workspace, Destination, Detail } from '../contracts'
import { StudioContext, useWire } from '../shared/hooks'
import { fault, hideView, setWorkspace, stopPreview } from '../bridge'
import { listenForMarks, type MarkRequest } from '../cases/saveCase'
import { CaseMarker } from '../cases/CaseMarker'
import { CaseLab } from '../cases/CaseLab'
import { Capture } from '../capture/Capture'
import { Policies } from '../policies/Policies'
import { TodoList } from '../healing/TodoList'
import { Repair } from '../healing/Repair'
import { defaultURL } from './navigation'
import { Browser, type ViewState } from './Browser'
import { useAgentMode } from './useAgentMode'
import { useEnvironments } from './useEnvironments'
import { Logo, Navigation } from './WorkspaceNav'
import { EnvironmentManager } from './EnvironmentManager'

export function Studio() {
  const { message } = App.useApp()
  const [workspace, setSpace] = useState<Workspace>('browse')
  const [destination, choose] = useState<Destination>({})
  const [repair, setRepair] = useState<Detail>()
  const [managing, setManaging] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [activeDialog, setDialog] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [locked, setLocked] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [page, setPage] = useState<ViewState>({ url: defaultURL })
  const [hits, setHits] = useState<string[]>([])
  const mode = useAgentMode()
  const [marking, mark] = useState<MarkRequest>()
  useEffect(() => listenForMarks(mark), [])
  const busy = locked || switching || !!marking
  const report = (error: unknown) => {
    void message.error(fault(error))
  }
  const { envs, env, data, load, reload, loading, error, initialize } = useEnvironments(() => {
    setSpace('browse')
    setCollapsed(false)
    choose({})
    setRepair(undefined)
    setHits([])
  })
  useWire<ViewState>('view.changed', (value) => setPage((previous) => ({ ...previous, ...value })))
  useWire<{ ids: string[] }>('policy.status', (value) => setHits(value.ids))
  useWire('matcher.blocked', () => {
    void message.info({ key: 'blocked', content: '此区域已被访问策略限制', duration: 1.8 })
  })
  useWire<{ message: string }>('service.error', (e) => report(e.message))
  const [changed, notify] = useState(0)
  useWire('health.changed', () => notify((n) => n + 1))
  useEffect(() => {
    if (!changed) return
    const timer = setTimeout(() => void reload().catch(report), 360)
    return () => clearTimeout(timer)
  }, [changed, reload])
  async function selectEnvironment(id: string) {
    setSwitching(true)
    try {
      await load(id)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  async function switchTo(next: Workspace, where: Destination = {}, detail?: Detail) {
    if (busy) return
    if (next === workspace && !detail && !repair) return
    setSwitching(true)
    try {
      await stopPreview()
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      setSpace(next)
      choose(where)
      setRepair(detail)
      void reload().catch(report)
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  if (loading || !env || error)
    return (
      <main className="launch">
        <Logo />
        {loading ? (
          <Spin />
        ) : (
          <>
            <WifiOff />
            <h2>当前无法连接工作台</h2>
            <p>{error}</p>
            <Button type="primary" onClick={initialize}>
              重新连接
            </Button>
          </>
        )}
      </main>
    )
  const browser = workspace === 'browse' || (workspace === 'healing' && !!repair)
  return (
    <StudioContext.Provider
      value={{
        workspace,
        env,
        data,
        hits,
        destination: destination,
        reload,
        switchTo,
        busy,
        lock: setLocked,
        mode,
        showModal: setDialog,
        activeDialog,
      }}
    >
      <main className="studio">
        <Navigation
          queue={data.todos.length}
          envs={envs}
          onManage={() => setManaging(true)}
          onSelect={selectEnvironment}
          onSelecting={setSelecting}
        />
        {managing && (
          <EnvironmentManager close={() => setManaging(false)} envs={envs} refresh={load} />
        )}
        {browser ? (
          <div className={'workspace' + (collapsed ? ' wide' : '')}>
            <Browser
              page={page}
              collapsed={collapsed}
              toggle={() => setCollapsed(!collapsed)}
              blocked={!!marking || activeDialog || switching || (selecting && collapsed)}
            />
            <aside className="panel" hidden={collapsed}>
              <div className="panel-body" key={env.id + workspace}>
                {repair ? (
                  <Repair target={repair} page={page} />
                ) : (
                  <Capture page={page} onDestination={choose} />
                )}
              </div>
            </aside>
          </div>
        ) : workspace === 'policies' ? (
          <Policies />
        ) : workspace === 'healing' ? (
          <TodoList />
        ) : (
          <CaseLab />
        )}
      </main>
      {marking && <CaseMarker request={marking} close={() => mark(undefined)} />}
    </StudioContext.Provider>
  )
}
