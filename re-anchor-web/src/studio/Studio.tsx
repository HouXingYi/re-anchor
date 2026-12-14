import { useState } from 'react'
import { Button, App, ConfigProvider, Spin } from 'antd'
import { WifiOff } from 'lucide-react'

import type { Workspace } from '../contracts'
import { isActive } from '../replay/runState'
import { useWire, StudioContext } from '../shared/hooks'
import { fault, hideView, setWorkspace, stopPreview } from '../bridge'
import { CaseLab } from '../cases/CaseLab'
import { Replay } from '../replay/Replay'
import { Capture } from '../capture/Capture'

import { defaultURL } from './navigation'
import { Browser, type ViewState } from './Browser'
import { useAgentMode } from './useAgentMode'
import { useEnvironments } from './useEnvironments'
import { useRunEvents, usePendingRuns } from './useRunEvents'
import { Navigation, Logo } from './WorkspaceNav'
import { ScheduledRun } from './ScheduledRun'
import { EnvironmentManager } from './EnvironmentManager'

export function Studio() {
  const { message } = App.useApp()
  const [workspace, changeWorkspace] = useState<Workspace>('browse')
  const [managing, setManaging] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [activeDialog, setDialog] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [captureLock, lockCapture] = useState(false)
  const [testLock, lockTest] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [page, setPage] = useState<ViewState>({ url: defaultURL })
  useWire<ViewState>('view.changed', (value) => setPage((previous) => ({ ...previous, ...value })))
  function onEnvironmentActivated() {
    clearProgress()
    setCollapsed(false)
    changeWorkspace('browse')
  }
  const mode = useAgentMode()
  const { env, envs, tasks, task, selectTask, reload, load, loading, error, initialize } =
    useEnvironments(workspace, onEnvironmentActivated)
  const { progress, scheduled, onStart, clearProgress } = useRunEvents(env, selectTask, reload)
  const queue = usePendingRuns(env, workspace, progress?.status)
  const busy = switching || captureLock || testLock || isActive(progress)

  async function selectEnvironment(id: string) {
    setSwitching(true)
    try {
      await load(id)
    } catch (error) {
      void message.error(fault(error))
    } finally {
      setSwitching(false)
    }
  }
  async function switchTo(next: Workspace) {
    if (busy || next === workspace || activeDialog) return
    setSwitching(true)
    try {
      if (workspace === 'browse') await stopPreview()
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      changeWorkspace(next)
      void reload().catch((e) => message.error(fault(e)))
    } catch (e) {
      void message.error(fault(e))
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
            <h2>工作台暂时无法连接</h2>
            <p>{error}</p>
            <p>请检查桌面宿主和本机业务服务。</p>
            <Button type="primary" onClick={initialize}>
              重新连接
            </Button>
          </>
        )}
      </main>
    )
  const otherEnvironment = workspace === 'replay' && progress?.envId && progress.envId !== env.id
  const runEnv = otherEnvironment ? envs.find((item) => item.id === progress.envId) : undefined
  return (
    <StudioContext.Provider
      value={{
        workspace,
        env,
        tasks,
        task,
        reload,
        switchTo,
        selectTask,
        busy,
        mode,
        showModal: setDialog,
      }}
    >
      <ConfigProvider componentSize="middle">
        <main className="studio">
          <Navigation
            queue={queue}
            envs={envs}
            onManage={() => setManaging(true)}
            onSelect={selectEnvironment}
            onSelecting={setSelecting}
          />
          {managing && (
            <EnvironmentManager close={() => setManaging(false)} envs={envs} refresh={load} />
          )}
          {workspace === 'testing' ? (
            <CaseLab lock={lockTest} key={env.id} />
          ) : (
            <div className={'workspace' + (collapsed ? ' wide' : '')}>
              <Browser
                page={page}
                collapsed={collapsed}
                toggle={() => setCollapsed(!collapsed)}
                blocked={activeDialog || switching || (selecting && collapsed)}
              />
              <aside className="panel" hidden={collapsed} key={env.id}>
                <div className="panel-body" hidden={workspace !== 'browse'}>
                  <Capture lock={lockCapture} page={page} />
                </div>

                {otherEnvironment ? (
                  <ScheduledRun
                    progress={progress}
                    runEnv={runEnv}
                    scheduled={scheduled}
                    close={clearProgress}
                  />
                ) : (
                  workspace === 'replay' && <Replay progress={progress} onStart={onStart} />
                )}
              </aside>
            </div>
          )}
        </main>
      </ConfigProvider>
    </StudioContext.Provider>
  )
}
