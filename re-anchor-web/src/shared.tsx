import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { App, Button, Modal, Select } from 'antd'
import { BadgeCheck, ChevronDown, ClipboardCopy, Fingerprint as FingerprintIcon, Route, ShieldCheck } from 'lucide-react'
import { clipboard, fault, hideView, subscribe } from './bridge'
import { riskLabels, scopeLabels } from './model'
import type { Environment, Fingerprint, Step, Task, Workspace } from './model'

export interface Controller {
  workspace: Workspace
  env: Environment
  task?: Task
  tasks: Task[]
  selectTask: (id: string) => void
  reload: (choose?: string) => Promise<void>
  switchTo: (view: Workspace) => void
  busy: boolean
  mode: string
  showModal: (open: boolean) => void
}
export const Context = createContext<Controller | null>(null)
export const useStudio = () => useContext(Context)!
export function useWire<T>(name: string, fn: (value: T) => void) {
  const listener = useRef(fn)
  useLayoutEffect(() => { listener.current = fn })
  useEffect(() => subscribe((event) => {
    if (event.type === name) listener.current(event.payload as T)
  }), [name])
}

export function useAction() {
  const { message } = App.useApp()
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  async function perform(work: () => Promise<unknown>, success?: string) {
    if (locked.current) return
    locked.current = true
    setPending(true)
    try {
      await work()
      if (success) void message.success(success)
    } catch (e) {
      void message.error(fault(e))
    } finally {
      setPending(false)
      locked.current = false
    }
  }
  return { perform, pending, message }
}

/** Electron draws WebContentsView over the renderer. Hide it before presenting any dialog. */
export function Sheet({ title, children, close, width = 540, locked = false }: {
  title: string; children: ReactNode; close: () => void; width?: number; locked?: boolean
}) {
  const { showModal } = useStudio()
  const [visible, setVisible] = useState(false)
  const { message } = App.useApp()
  useLayoutEffect(() => {
    let active = true
    showModal(true)
    hideView().then(() => { if (active) setVisible(true) }).catch((error) => {
      if (active) { void message.error(fault(error)); close() }
    })
    return () => { active = false; showModal(false) }
  }, [])
  return <Modal title={title} open={visible} width={width} footer={null} onCancel={close}
    centered maskClosable={!locked} keyboard={!locked} closable={!locked}>
    <div className="sheet-body">{children}</div>
  </Modal>
}
export function Heading({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return <div className="line"><h3>{children}</h3>{extra}</div>
}
export function Mode({ value }: { value?: string }) {
  return <span className="badge">{value === 'fixture' ? '本地样例' : value === 'external' || value === 'live' ? '外部模型' : '手动模式'}</span>
}
export function TaskPicker() {
  const { task, tasks, busy, selectTask } = useStudio()
  return <Select className="full" value={task?.id} disabled={busy || !tasks.length} placeholder="暂无已保存的指纹"
    aria-label="选择指纹任务" optionFilterProp="label" showSearch={tasks.length > 6} onChange={selectTask}
    options={tasks.map(t => ({ value: t.id, label: t.name + ' · V' + t.activeRev }))} />
}
export function StepList({ steps, active, final = false }: { steps: Step[]; active?: number; final?: boolean }) {
  return <ol className="step-list">{steps.map((step, i) => <li key={i} className={
    active == null ? '' : active > i + 1 || final ? 'done' : active === i + 1 ? 'current' : ''}>
    <span>{i + 1}</span><div>{step.intent || step.action}</div>
    {step.risk !== 'read' && <small className="warn">{riskLabels[step.risk || 'unknown']}</small>}
  </li>)}</ol>
}
export function Steps({ steps, startUrl }: { steps: Step[]; startUrl: string }) {
  return <details className="steps"><summary><Route size={15}/>操作路径 · {steps.length} 步<ChevronDown size={15}/></summary>
    <p className="muted wrap">{startUrl}</p><StepList steps={steps} />
  </details>
}
export function Bundle({ fp, task }: { fp: Fingerprint; task?: Task }) {
  const { perform } = useAction()
  const json = JSON.stringify(fp, null, 2)
  return <>
    <div className="block-intent"><FingerprintIcon size={17}/>{fp.intent}</div>
    <dl className="props">
      <dt>页面范围</dt><dd>{fp.scope.origin}{fp.scope.pathPrefix}</dd>
      <dt>定位边界</dt><dd>{fp.scope.roots?.map(h => h.kind === 'frame' ? 'iframe' : 'Open Shadow').join(' → ') || '当前主文档'}</dd>
      <dt>目标范围</dt><dd>{scopeLabels[fp.target.cardinality]}{fp.identity && ' · ' + fp.identity.expected}</dd>
      {fp.region && <><dt>区域</dt><dd><code>{fp.region.css}</code></dd></>}
      {fp.units && <><dt>重复单元</dt><dd><code>{fp.units.css}</code> {fp.units.unitKey}</dd></>}
      <dt>局部 CSS</dt><dd><code>{fp.target.css.join(', ')}</code></dd>
      <dt>匹配线索</dt><dd>{fp.target.signals?.map(x => [x.name || x.kind, x.equals ?? x.css].filter(Boolean).join(' = ')).join('、') || '直接定位'}</dd>
      <dt>排除依据</dt><dd>{fp.target.exclude?.map(x => x.css || x.kind).join('、') || (fp.units ? '不在目标行内的对象' : '无额外排除条件')}</dd>
      <dt>验证依据</dt><dd>{fp.verify?.coverage === 'eachUnit' ? '每个单元各一个' : fp.verify?.coverage === 'specifiedUnit' ? '指定单元唯一' : '目标特征'} · {fp.verify?.ready === 'regionVisible' ? '区域可见' : '文档可用'}</dd>
    </dl>
    {task && <Steps steps={task.steps} startUrl={task.startUrl} />}
    <details><summary>查看完整指纹 JSON</summary><pre>{json}</pre></details>
    <p className="muted">指纹中的页面地址和业务标识可能包含内部信息，复制前请核对。</p>
    <div className="actions"><Button icon={<ClipboardCopy size={15}/>} onClick={() => perform(() => clipboard(fp.target.css.join(', ')), '已复制局部 CSS')}>复制 CSS</Button>
      <Button type="primary" onClick={() => perform(() => clipboard(json), '已复制指纹 JSON')}>复制指纹 JSON</Button></div>
  </>
}
export function EmptyTask() {
  const { switchTo } = useStudio()
  return <div className="empty"><ShieldCheck size={35}/><h3>还没有可复验的指纹</h3>
    <p>录制操作路径，点选目标并确认匹配结果，再回来复验。</p>
    <Button type="primary" onClick={() => switchTo('browse')}>去浏览与采集</Button></div>
}
export function Success({ children }: { children: ReactNode }) {
  return <div className="note positive"><BadgeCheck size={16}/><div>{children}</div></div>
}
