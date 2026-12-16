import { useEffect, useRef, useState } from 'react'
import { Button, ConfigProvider } from 'antd'
import { ChevronDown, ChevronUp, Eye, EyeOff, Redo2, Scan, Undo2 } from 'lucide-react'
import { fault, invoke, stopPreview } from '../bridge'
import type { Destination, PickedTarget } from '../contracts'
import { useWire, useAction, useStudio } from '../shared/hooks'
import { captureConflict, masks, matchLabel } from '../shared/rules'
import type { ViewState } from '../studio/Browser'
import { Conversation, useAssistant } from './Analyze'
import {
  changeEntry,
  commit,
  initialBoard,
  pickedEntry,
  step,
  toTarget,
  type Board,
  type History,
} from './board'
import { Configuration } from './Configuration'
import { Guide } from './Guide'
import { Footer } from './Footer'
import { publish, sample, type Saved } from './publish'
import { Split } from './Split'

type Props = { page: ViewState; onDestination: (d: Destination) => void }

export function Capture({ page, onDestination }: Props) {
  const { env, data, destination } = useStudio()
  const { perform, pending } = useAction()
  const [version, reset] = useState(0)
  const [saved, show] = useState<Saved>()
  const conflict = captureConflict(data, page.url, destination)
  function finish(result?: Saved) {
    show(result)
    reset((n) => n + 1)
    onDestination(result ? { policyId: result.policy.id, ruleId: result.rule.id } : {})
  }
  if (conflict)
    return (
      <div className="unit">
        <div className="line">
          <h2>
            <Scan size={18} />
            屏蔽设置
          </h2>
          <button className="link" onClick={() => finish()}>
            取消关联
          </button>
        </div>
        <p role="alert" className="note caution">
          {conflict.message}
        </p>
        {conflict.original && (
          <Button
            type="primary"
            loading={pending}
            disabled={page.loading}
            onClick={() =>
              perform(() => invoke('view.navigate', { envId: env.id, url: conflict.original }))
            }
          >
            打开原网址
          </Button>
        )}
      </div>
    )
  return (
    <Session
      key={[page.url, version, destination.replace?.id].join('|')}
      page={page}
      finish={finish}
      saved={saved}
    />
  )
}

function Session({
  page,
  finish,
  saved,
}: {
  page: ViewState
  finish: (result?: Saved) => void
  saved?: Saved
}) {
  const { url } = page
  const { data, destination, env, lock, reload } = useStudio()
  const { perform, pending, message } = useAction()
  const [history, record] = useState<History>(() => ({
    present: initialBoard(data, url, destination),
    past: [],
    future: [],
  }))
  const [collapsed, collapse] = useState(false)
  const [picking, select] = useState<'append' | 'replace'>()
  const [error, report] = useState('')
  const board = history.present
  const { route, targets, active } = board
  const entry = targets[active]
  const alive = useRef(true)
  const pickRequest = useRef(0)
  const documentVersion = useRef(0)
  const hasDraft = !!entry || !!history.past.length || !!history.future.length
  function apply(next: Board, editing?: string) {
    report('')
    record((h) => commit(h, next, editing))
  }
  const chat = useAssistant(board, url, apply, !!(page.loading || picking))
  const { verification } = chat
  const readOnly = chat.thinking || pending || !!picking || !!page.loading
  const busy = hasDraft || !!picking || pending || chat.thinking
  const canSample = Boolean(entry || error || chat.failed)

  useEffect(() => {
    lock(busy)
    return () => lock(false)
  }, [lock, busy])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // The same URL may reload while editing. Keep its configuration and history,
  // but discard references and pending operations from the previous document.
  useEffect(() => {
    if (page.loading) {
      documentVersion.current++
      select(undefined)
    }
  }, [page.loading])
  useEffect(() => {
    if (!picking) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') select(undefined)
    }
    window.addEventListener('keydown', escape)
    return () => {
      pickRequest.current++
      window.removeEventListener('keydown', escape)
      void invoke('capture.cancel').catch(() => {})
    }
  }, [picking])

  function start(replace: boolean) {
    const request = ++pickRequest.current
    report('')
    collapse(false)
    select(replace ? 'replace' : 'append')
    void perform(async () => {
      try {
        await stopPreview()
        if (alive.current && pickRequest.current === request) await invoke('capture.pick')
      } catch (e) {
        select(undefined)
        report(fault(e))
      }
    })
  }
  useWire<PickedTarget>('capture.picked', (picked) => {
    if (!picking || page.loading) return
    select(undefined)
    const adding = picking === 'append'
    const next = pickedEntry(picked, adding ? undefined : entry)
    apply(
      adding
        ? { ...board, targets: [...targets, next], active: targets.length }
        : changeEntry(board, next),
    )
  })
  useWire('capture.cancelled', () => select(undefined))
  useWire<{ reason: string }>('capture.error', (event) => {
    if (!picking) return
    select(undefined)
    report(
      event.reason === 'SENSITIVE_CONTROL'
        ? '该输入框不支持采集，请改选上级区域。'
        : '未能读取目标，请展开对应区域再点选。',
    )
  })

  async function save() {
    if (readOnly || !verification.valid) return
    const version = documentVersion.current
    try {
      const result = await publish(
        env.id,
        url,
        board,
        verification.valid,
        () => alive.current && version === documentVersion.current,
      )
      await reload().catch(() =>
        message.warning('已保存。暂时无法刷新策略列表，请重新打开工作台。'),
      )
      if (alive.current) finish(result)
    } catch (e) {
      report(fault(e))
      verification.retry()
      throw e
    }
  }
  async function addSample() {
    try {
      const ok = await sample(
        env.id,
        url,
        board,
        chat.failed || error ? undefined : verification.valid,
        chat.failed ? chat.intent : error ? '未能采集' : undefined,
      )
      if (ok) {
        void message.success('已加入测试实验室。')
        await reload()
      }
    } finally {
      verification.retry()
    }
  }

  function renderSettings() {
    if (!entry || picking)
      return (
        <Guide
          url={url}
          disabled={readOnly}
          error={error}
          saved={!busy ? saved : undefined}
          start={() => start(false)}
          cancel={picking ? () => select(undefined) : undefined}
        />
      )
    const preview = (
      <Button
        className="cap-preview"
        data-testid="mask-preview"
        icon={verification.masked ? <EyeOff size={15} /> : <Eye size={15} />}
        disabled={readOnly || !verification.valid}
        aria-pressed={verification.masked}
        title={
          !verification.valid
            ? '页面验证通过后可以预览'
            : verification.masked
              ? '恢复当前页的高亮标记'
              : '仅在当前页预览所选目标的' + masks[entry.mask] + '效果'
        }
        onClick={() => void perform(() => verification.toggle(active))}
      >
        {verification.masked ? '退出预览' : '预览屏蔽'}
      </Button>
    )
    if (collapsed)
      return (
        <div className="line">
          <button className="cap-summary flex" title="展开配置" onClick={() => collapse(false)}>
            <strong>
              {entry.name || '未命名目标'}
              {targets.length > 1 && ' 等 ' + targets.length + ' 个目标'}
            </strong>
            <small>
              {matchLabel(toTarget(entry).fingerprint)} · {masks[entry.mask]} · {route.ruleName}
            </small>
          </button>
          {preview}
        </div>
      )
    return (
      <ConfigProvider componentDisabled={readOnly}>
        <fieldset
          className="cap-form"
          disabled={readOnly}
          onBlur={() => record((h) => (h.editing ? { ...h, editing: undefined } : h))}
        >
          <Configuration
            board={board}
            preview={preview}
            url={url}
            apply={apply}
            pick={start}
            activate={(index) => {
              if (verification.masked) verification.retry()
              record((h) => ({
                ...h,
                editing: undefined,
                present: { ...h.present, active: index },
              }))
            }}
            layer={(id) =>
              void perform(async () => {
                const version = documentVersion.current
                const pick = await invoke<PickedTarget>('capture.layer', { id })
                if (!alive.current || version !== documentVersion.current) return
                apply(changeEntry(board, pickedEntry(pick, entry)))
              })
            }
          />
        </fieldset>
      </ConfigProvider>
    )
  }
  const mark = !!(error || chat.failed || !verification.valid)
  return (
    <div className="cap-workbench">
      <header className="panel-title">
        <h2>
          <Scan size={17} />
          {hasDraft ? '屏蔽草稿' : '屏蔽设置'}
        </h2>
        <div className="actions">
          {hasDraft && (
            <>
              <button
                className="cap-icon"
                title="撤销"
                aria-label="撤销"
                data-testid="undo"
                disabled={readOnly || !history.past.length}
                onClick={() => {
                  report('')
                  record(step(history, true))
                }}
              >
                <Undo2 size={16} />
              </button>
              <button
                className="cap-icon"
                title="重做"
                aria-label="重做"
                data-testid="redo"
                disabled={readOnly || !history.future.length}
                onClick={() => {
                  report('')
                  record(step(history, false))
                }}
              >
                <Redo2 size={16} />
              </button>
              {entry && !picking && (
                <button
                  className="cap-icon"
                  data-testid="collapse-settings"
                  title={collapsed ? '展开配置' : '收起配置'}
                  aria-label={collapsed ? '展开配置' : '收起配置'}
                  aria-expanded={!collapsed}
                  onClick={() => collapse(!collapsed)}
                >
                  {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                </button>
              )}
            </>
          )}
          {(hasDraft || destination.policyId || chat.messages.length > 0) && !picking && (
            <button className="link" disabled={readOnly} onClick={() => finish()}>
              {hasDraft ? '放弃草稿' : destination.policyId ? '取消关联' : '清空对话'}
            </button>
          )}
        </div>
      </header>
      <Split collapsed={collapsed && !!entry && !picking} settings={renderSettings()}>
        <Conversation
          chat={chat}
          disabled={pending || !!page.loading || !!picking}
          hasTargets={!!entry}
        />
      </Split>
      {canSample && !picking && (
        <Footer
          board={board}
          url={url}
          readOnly={readOnly}
          error={error}
          mark={mark}
          verification={verification}
          apply={apply}
          save={() => void perform(save)}
          addSample={() => void perform(addSample)}
        />
      )}
    </div>
  )
}
