import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { App, Button, ConfigProvider, Input, Select, Spin } from 'antd'
import { Anchor, ArrowLeft, ArrowRight, CircleAlert, Globe2, Layers3, Library, LoaderCircle, Maximize2, Minimize2, MousePointer2, Pencil, PlayCircle, RotateCw, Settings2, Trash2, WifiOff } from 'lucide-react'
import { api, fault, hideView, invoke, setWorkspace, standalone } from './bridge'
import { defaultURL, isActive, label, validURL } from './model'
import type { Environment, Run, Task, Workspace } from './model'
import { Context, Sheet, useAction, useStudio, useWire } from './shared'
import { Capture } from './Capture'
import { Replay } from './Replay'
import { CaseLab } from './CaseLab'
const DemoPage = import.meta.env.DEV ? lazy(() => import('./DemoPage')) : null

const views = [
  { id: 'browse', text: '浏览与采集', Icon: MousePointer2 },
  { id: 'replay', text: '回放与自愈', Icon: PlayCircle },
  { id: 'testing', text: '测试用例集', Icon: Library },
] as const
interface ViewState { url: string; title?: string; loading?: boolean }
const blank = { url: defaultURL }
function Browser({ page, collapsed, toggle, blocked }: {
  page: ViewState; collapsed: boolean; toggle: () => void; blocked: boolean
}) {
  const { workspace, env, busy } = useStudio()
  const readOnly = workspace === 'replay'
  const [text, setText] = useState(page.url)
  const [editing, setEditing] = useState(false)
  const { perform } = useAction()
  useEffect(() => { if (!editing) setText(page.url) }, [page.url, editing])
  const navigate = () => perform(() => invoke('view.navigate', { url: validURL(text), envId: env.id }))
  return <section className="browser">
    <div className="toolbar">
      {!readOnly && <>{([
        ['back', '后退', ArrowLeft], ['forward', '前进', ArrowRight], ['reload', '刷新', RotateCw],
      ] as const).map(([method, title, Icon]) =>
        <Button key={method} disabled={standalone || busy} title={title} aria-label={title} type="text" icon={<Icon size={16}/>}
          onClick={() => perform(() => invoke('view.' + method))}/>)}</>}
      {readOnly && <span className="badge">只读回放</span>}
      <Input prefix={page.loading ? <LoaderCircle size={15} className="spin"/> : <Globe2 size={15}/>}
        className="address" aria-label="页面地址" title={page.title} value={text} onChange={e => setText(e.target.value)}
        onFocus={e => { setEditing(true); e.target.select() }} onBlur={() => setEditing(false)}
        onPressEnter={() => { if (!standalone && !readOnly && !busy) void navigate() }}
        readOnly={readOnly || standalone || busy}
        suffix={!readOnly && !standalone ? <button className="go" aria-label="访问网址" disabled={busy}
          onMouseDown={e => e.preventDefault()} onClick={navigate}><ArrowRight size={16}/></button> : null}/>
      {!readOnly && !standalone && <Button type="text" className="fixture-link" disabled={busy}
        onClick={() => perform(() => invoke('view.navigate', { envId: env.id, url: defaultURL }))}>履约示例</Button>}
      <Button type="text" aria-label={collapsed ? '展开工具面板' : '收起工具面板'}
        title={collapsed ? '展开面板' : '收起面板'} icon={collapsed ? <Minimize2 size={16}/> : <Maximize2 size={16}/>} onClick={toggle}/>
    </div>
    <Viewport blocked={blocked} />
  </section>
}
export function Viewport({ blocked = false }: { blocked?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { workspace, env } = useStudio()
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = ref.current!
    if (standalone) return
    if (blocked) {
      void hideView().catch(e => setError(fault(e)))
      return
    }
    let frame = 0
    const sync = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = node.getBoundingClientRect()
        const width = Math.max(0, Math.round(rect.width))
        const height = Math.max(0, Math.round(rect.height))
        void invoke('view.bounds', { x: Math.round(rect.x), y: Math.round(rect.y), width, height, visible: width > 0 && height > 0 })
          .then(() => setError('')).catch(e => setError(fault(e)))
      })
    }
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', sync)
      observer.disconnect()
      void hideView().catch(() => {})
    }
  }, [blocked, workspace, env.id])
  return <div className="viewport" ref={ref}>
    {standalone && DemoPage ? <Suspense fallback={<Spin/>}><DemoPage/></Suspense> : <div className="viewport-hint">
      <Globe2 size={28}/>{error || (workspace === 'replay' ? '授权复验后，在此查看执行画面' : '正在连接内置浏览器…')}
    </div>}
  </div>
}
function EnvManager({ close, envs, refresh }: { close: () => void; envs: Environment[]; refresh: (id?: string) => Promise<void> }) {
  const [editId, setEditId] = useState('')
  const [name, setName] = useState('')
  const [remove, setRemove] = useState('')
  const { perform, pending } = useAction()
  const { env } = useStudio()
  function save() {
    if (!name.trim()) return
    void perform(async () => {
      const updated = await api<Environment>(editId ? '/environments/' + editId : '/environments', editId ? 'PATCH' : 'POST', { name: name.trim() })
      await refresh(editId ? env.id : updated.id)
      close()
    })
  }
  return <Sheet title="管理浏览器环境" close={close} locked={pending}>
    <p className="muted">每个环境独立保存登录状态和任务。改名不会影响会话。</p>
    <div className="env-list">{envs.map(item => <div className="line" key={item.id}>
      <strong>{item.name} {env.id === item.id && <span className="badge">当前</span>}</strong>
      <div className="actions">
        <Button type="text" title="改名" icon={<Pencil size={15}/>} onClick={() => { setEditId(item.id); setName(item.name); setRemove('') }}/>
        <Button type="text" title="删除" danger disabled={envs.length < 2 || item.id === env.id} icon={<Trash2 size={15}/>} onClick={() => {
          void perform(async () => {
            const tasks = await api<Task[]>('/tasks?envId=' + item.id)
            if (tasks.length) throw Error('该环境仍关联 ' + tasks.length + ' 个任务，请先处理关联任务。')
            setRemove(item.id)
          })
        }}/>
      </div>
    </div>)}</div>
    {remove ? <>
      <div className="note caution">将永久清除此环境的登录记录与站点数据，无法恢复。</div>
      <div className="actions end"><Button onClick={() => setRemove('')}>取消</Button>
        <Button danger type="primary" loading={pending} onClick={() => perform(async () => {
          await invoke('environment.clear', { envId: remove })
          await api('/environments/' + remove + '?partitionCleared=true', 'DELETE')
          setRemove('')
          await refresh(env.id)
        })}>清除并删除</Button></div>
    </> : <div className="actions">
      <Input className="flex" aria-label="环境名称" placeholder={editId ? '新名称' : '输入新环境名称'} value={name} maxLength={48} onChange={e => setName(e.target.value)} onPressEnter={save} />
      {editId && <Button onClick={() => { setEditId(''); setName('') }}>取消</Button>}
      <Button type="primary" disabled={!name.trim()} loading={pending} onClick={save}>{editId ? '确认改名' : '新建环境'}</Button>
    </div>}
    <p className="muted">删除前请切换到其他环境，且确保待删除环境没有关联任务。</p>
  </Sheet>
}
export function Studio() {
  const { message } = App.useApp()
  const [workspace, changeWorkspace] = useState<Workspace>('browse')
  const [envs, setEnvs] = useState<Environment[]>([])
  const [env, setEnv] = useState<Environment>()
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskId, selectTask] = useState('')
  const [queue, setQueue] = useState<{ name: string; envId: string; blockedReason?: string }[]>([])
  const [mode, setMode] = useState('')
  const [error, setError] = useState('')
  const [managing, setManaging] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [activeDialog, setDialog] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [captureLock, lockCapture] = useState(false)
  const [testLock, lockTest] = useState(false)
  const [progress, setProgress] = useState<Run>()
  const [scheduled, setScheduled] = useState<Task>()
  const [page, setPage] = useState<ViewState>(blank)
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState(false)
  const active = useRef('')
  const busy = switching || captureLock || testLock || isActive(progress)
  const task = tasks.find(t => t.id === taskId) || tasks[0]
  const getTasks = async (id: string) => api<Task[]>('/tasks?envId=' + encodeURIComponent(id))
  const reload = useCallback(async (choose?: string) => {
    const id = active.current
    if (!id) return
    const fresh = await getTasks(id)
    if (id !== active.current) return
    setTasks(fresh)
    if (choose) selectTask(choose)
  }, [])
  async function load(id?: string) {
    const records = await api<Environment[]>('/environments')
    if (!records.length) records.push(await api<Environment>('/environments', 'POST', { name: '默认环境' }))
    const next = records.find(e => e.id === id) || records[0]
    if (active.current !== next.id) {
      const list = await getTasks(next.id)
      if (active.current && workspace === 'browse') await stopPreview()
      await setWorkspace('browse')
      await invoke('view.navigate', { envId: next.id, url: defaultURL })
      active.current = next.id
      setTasks(list)
      selectTask('')
      setProgress(undefined)
      setCollapsed(false)
      changeWorkspace('browse')
    }
    setEnv(next)
    setEnvs(records)
    const capability = await api<{ mode?: string }>('/capabilities').catch(() => ({ mode: '' }))
    setMode(capability.mode || '')
  }
  async function initialize() {
    setError('')
    setLoading(true)
    try { await load() } catch (e) { setError(fault(e)) }
    finally { setLoading(false) }
  }
  useEffect(() => { void initialize() }, [])
  useEffect(() => {
    if (!env) return
    let mounted = true
    const poll = async () => {
      try {
        const pending = await api<typeof queue>('/pending-runs')
        if (mounted) setQueue(pending)
      } catch { /* IPC connection health is shown when a command fails. */ }
    }
    void poll()
    const timer = window.setInterval(poll, 15000)
    return () => { mounted = false; clearInterval(timer) }
  }, [env, workspace, progress?.status])
  useWire<ViewState>('view.changed', value => setPage(p => ({ ...p, ...value })))
  const previousError = useRef('')
  useWire<{ message: string }>('service.error', e => {
    if (previousError.current !== e.message) void message.error(e.message)
    previousError.current = e.message
  })
  useWire<Run>('replay.progress', run => {
    setProgress(run)
    if (run.envId && run.envId !== env?.id) {
      if (run.taskId !== scheduled?.id) void api<Task>('/tasks/' + run.taskId).then(setScheduled).catch(e => message.error(fault(e)))
    } else if (run.taskId) selectTask(run.taskId)
    if (!isActive(run)) void reload().catch(e => message.error(fault(e)))
  })
  async function switchTo(next: Workspace) {
    if (busy || next === workspace || activeDialog) return
    setSwitching(true)
    try {
      if (workspace === 'browse') await stopPreview()
      await hideView()
      await setWorkspace(next)
      setCollapsed(false)
      changeWorkspace(next)
      void reload().catch(e => message.error(fault(e)))
    } catch (e) { void message.error(fault(e)) }
    finally { setSwitching(false) }
  }
  if (loading || !env || error) return <main className="launch">
    <Logo/>{loading ? <Spin/> : <><WifiOff/><h2>工作台暂时无法连接</h2>
      <p>{error}</p><p>请检查桌面宿主和本机业务服务。</p><Button type="primary" onClick={initialize}>重新连接</Button></>}
  </main>
  const foreign = workspace === 'replay' && progress?.envId && progress.envId !== env.id
  const runEnv = foreign ? envs.find(item => item.id === progress.envId) : undefined
  return <Context.Provider value={{ workspace, env, tasks, task, reload, switchTo, selectTask, busy, mode, showModal: setDialog }}>
    <ConfigProvider componentSize="middle">
      <main className="studio">
        <header className="nav"><Logo/>
          <nav aria-label="工作区">{views.map(({ id, text, Icon }) =>
            <button type="button" aria-pressed={workspace === id} key={id} disabled={busy && workspace !== id}
              onClick={() => switchTo(id)}><Icon size={17}/>{text}{id === 'replay' && queue.length > 0 && <sup title={queue.map(item =>
                (envs.find(e => e.id === item.envId)?.name || '') + ' · ' + item.name + ' · ' + label(item.blockedReason || 'PENDING')).join('\n')}>{queue.length}</sup>}</button>
          )}</nav>
          <div className="nav-tools">
            {standalone && <span className="demo-label"><CircleAlert size={13}/>本地演示</span>}
            <Select prefix={<Layers3 size={15}/>} value={env.id} aria-label="浏览器环境" className="environment"
              onOpenChange={setSelecting}
              disabled={busy} options={envs.map(e => ({ label: e.name, value: e.id }))}
              onChange={async id => {
                setSwitching(true)
                try { await load(id) } catch (e) { void message.error(fault(e)) } finally { setSwitching(false) }
              }}/>
            <Button type="text" title="管理浏览器环境" aria-label="管理浏览器环境" disabled={busy}
              icon={<Settings2 size={17}/>} onClick={() => setManaging(true)}/>
          </div>
        </header>
        {managing && <EnvManager close={() => setManaging(false)} envs={envs} refresh={load}/>}
        {workspace === 'testing' ? <CaseLab lock={lockTest} key={env.id}/> :
          <div className={'workspace' + (collapsed ? ' wide' : '')}>
            <Browser page={page} collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} blocked={activeDialog || switching || (selecting && collapsed)}/>
            <aside className="panel" hidden={collapsed} key={env.id}>
              <div className="panel-body" hidden={workspace !== 'browse'}><Capture lock={lockCapture} page={page}/></div>
              {foreign ? <div className="panel-body">
                <header className="panel-title"><h2>定时检查</h2><span className="badge">{runEnv?.name || progress.envId}</span></header>
                <section className="unit">
                  <h3>{scheduled?.id === progress.taskId ? scheduled.name : '跨环境任务'} · V{progress.revision}</h3>
                  <p className="note">当前正在查看其他环境的定时记录，浏览环境仍为「{env.name}」。</p>
                  <strong>{progress.stepNo || 0} / {progress.total || 0} 步 · {progress.message}</strong>
                  {isActive(progress) ? <div className="actions equal">
                    <Button onClick={() => invoke(progress.status === 'PAUSED' ? 'replay.resume' : 'replay.pause', { runId: progress.runId }).catch(e => message.error(fault(e)))}>{progress.status === 'PAUSED' ? '继续' : '暂停'}</Button>
                    <Button danger onClick={() => invoke('replay.stop', { runId: progress.runId }).catch(e => message.error(fault(e)))}>终止</Button>
                  </div> : <Button onClick={() => setProgress(undefined)}>返回当前环境</Button>}
                </section>
              </div> : workspace === 'replay' && <Replay progress={progress} onStart={r => setProgress(prev =>
                prev?.runId === r.runId && r.status === 'RUNNING' ? prev : r)}/>}
            </aside>
          </div>}
      </main>
    </ConfigProvider>
  </Context.Provider>
}
function Logo() {
  return <div className="brand"><span><Anchor size={21} strokeWidth={2.2}/></span>Re:Anchor</div>
}
async function stopPreview() {
  await Promise.allSettled([invoke('matcher.block', { enabled: false }), invoke('matcher.clear')])
}
