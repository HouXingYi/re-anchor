import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dequal } from 'dequal/lite'
import { Button, ConfigProvider } from 'antd'
import { ChevronDown, ChevronUp, Eye, EyeOff, ListChecks, Redo2, Scan, Undo2 } from 'lucide-react'
import { fault, invoke, stopPreview } from '../bridge'
import type { Destination, PickedTarget } from '../contracts'
import { useWire, useAction, useStudio } from '../shared/hooks'
import { captureConflict, masks, matchLabel } from '../shared/rules'
import type { ViewState } from '../studio/Browser'
import { Conversation, useAssistant } from './Analyze'
import {
  changeEntry,
  commit,
  affected,
  initialBoard,
  pickedEntry,
  routeProblem,
  selectRule,
  step,
  toTarget,
  type Board,
  type History,
  type Route,
} from './board'
import { CaptureCollection, type CaptureCollectionItem as CollectionItem } from './Collection'
import { Configuration } from './Configuration'
import { Guide } from './Guide'
import { Footer } from './Footer'
import { requiresCandidateChoice } from './plan'
import { publishSelection, TargetVerificationError, type Saved } from './publish'
import { Split } from './Split'
import { openedEvidence, type Check } from './verification'

type Props = { page: ViewState; onDestination: (d: Destination) => void }

export function Capture({ page, onDestination }: Props) {
  const { envId, data, destination } = useStudio()
  const { perform, pending } = useAction()
  const conflict = captureConflict(data, page.url, destination)
  return (
    <Session
      key={page.url}
      page={page}
      onDestination={onDestination}
      conflict={conflict}
      openOriginal={(url) => void perform(() => invoke('view.navigate', { envId, url }))}
      openingOriginal={pending}
    />
  )
}

const MAX_TARGETS = 32
const pickErrors: Record<string, string> = {
  SENSITIVE_CONTROL: '该输入框不支持采集，请改选上级区域。',
  POPUP_UNVERIFIED: '未能确认整个浮层。请将鼠标移入已展开的面板重试，或点选面板中的独立控件。',
  OBSCURED_TARGET: '这里已被屏蔽。请在访问策略中停用对应目标，再重新点选。',
}

type Seed = { version: number; board: Board }
type Screen = 'capture' | 'collection' | 'edit'
type PickKind = 'target' | 'reference'

function Session({
  page,
  onDestination,
  conflict,
  openOriginal,
  openingOriginal,
}: {
  page: ViewState
  onDestination: Props['onDestination']
  conflict: ReturnType<typeof captureConflict>
  openOriginal: (url: string) => void
  openingOriginal: boolean
}) {
  const { envId, data, destination, lock, reload } = useStudio()
  const { perform, pending, message } = useAction()
  const { url } = page
  const [seed, setSeed] = useState<Seed>(() => ({
    version: 0,
    board: initialBoard(data, url, destination),
  }))
  const [sharedRoute, setSharedRoute] = useState(seed.board.route)
  const [items, setItems] = useState<CollectionItem[]>([])
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [screen, setScreen] = useState<Screen>('capture')
  const [editing, setEditing] = useState<CollectionItem>()
  const [dirty, setDirty] = useState(seed.board.targets.length > 0)
  const [saved, setSaved] = useState<Saved>()
  const [feedback, setFeedback] = useState('')
  const [problem, setProblem] = useState('')
  const [connected, setConnected] = useState(!conflict)
  const alive = useRef(true)
  const documentVersion = useRef(0)
  const busy = dirty || items.length > 0 || screen === 'edit' || pending
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useLayoutEffect(() => {
    if (page.loading) documentVersion.current++
  }, [page.loading])
  useEffect(() => {
    lock(busy && (connected || !conflict))
    return () => lock(false)
  }, [lock, busy, connected, conflict?.message])
  useEffect(() => {
    if (!conflict && !connected) {
      const board = initialBoard(data, url, destination)
      setSharedRoute(board.route)
      setSeed((old) => ({ version: old.version + 1, board }))
      setConnected(true)
    }
  }, [conflict?.message, connected, data, url, destination])

  function nextRound(route = sharedRoute) {
    setDirty(false)
    setSeed((old) => ({ version: old.version + 1, board: { route, targets: [], active: 0 } }))
  }

  function openCollection() {
    setScreen('collection')
    setEditing(undefined)
    setProblem('')
  }

  function confirm(board: Board, count: number) {
    if (board.targets.length !== 1 || page.loading || pending) return
    if (!editing && items.length >= MAX_TARGETS) {
      void message.warning('采集清单已有 32 个目标，请先保存或移出部分目标。')
      return
    }
    const entry = board.targets[0]
    const item = { id: editing?.id ?? crypto.randomUUID(), entry, count }
    setSharedRoute(board.route)
    setItems((old) =>
      editing ? old.map((value) => (value.id === item.id ? item : value)) : [...old, item],
    )
    setFeedback('')
    setProblem('')
    if (editing) openCollection()
    else nextRound(board.route)
    void message.success(editing ? '已更新采集清单中的目标' : '已加入采集清单')
  }

  function toggle(id: string) {
    setSelected((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function remove(id: string) {
    setItems((old) => old.filter((item) => item.id !== id))
    setSelected((old) => new Set([...old].filter((value) => value !== id)))
    setFeedback('')
    setProblem('')
  }

  function edit(id: string) {
    const item = items.find((row) => row.id === id)
    if (!item || pending) return
    setEditing(item)
    setScreen('edit')
    setProblem('')
  }

  function saveChecked() {
    const chosen = items.filter((item) => selected.has(item.id))
    if (!chosen.length) return
    save({ route: sharedRoute, targets: chosen.map((item) => item.entry), active: 0 }, chosen)
  }

  function save(
    board: Board,
    chosen?: CollectionItem[],
    report: (detail: string) => void = setProblem,
    shown?: Check,
  ) {
    if (page.loading || pending || (!chosen && board.targets.length !== 1)) return
    const issue = routeProblem(board, data, url)
    if (issue) {
      report(issue)
      return
    }
    const epoch = documentVersion.current
    const isCurrent = () => alive.current && epoch === documentVersion.current
    setFeedback('')
    report('')
    void perform(async () => {
      try {
        const result = await publishSelection(envId, url, board, isCurrent, shown)
        if (!alive.current) return
        const submitted = new Set(chosen?.map((item) => item.id))
        const remaining = items.filter((item) => !submitted.has(item.id))
        const keepQueueRoute =
          remaining.length > 0 &&
          ((!chosen && !dequal(board.route, sharedRoute)) ||
            (result.rule.id !== sharedRoute.ruleId && remaining.some((item) => item.entry.id)))
        const savedRoute = {
          policyId: result.policy.id,
          policyName: result.policy.name,
          ...selectRule(result.rule, url),
        }
        const queueRoute = keepQueueRoute
          ? {
              ...sharedRoute,
              expectedPattern:
                result.rule.id === sharedRoute.ruleId
                  ? result.rule.pattern
                  : sharedRoute.expectedPattern,
            }
          : savedRoute
        setSharedRoute(queueRoute)
        setSaved(result)
        if (chosen) {
          setItems(remaining)
          setSelected(new Set())
          const detail =
            chosen.length === 1
              ? '「' + chosen[0].entry.name + '」'
              : ' ' + chosen.length + ' 个目标'
          setFeedback(
            '已保存' +
              detail +
              (remaining.length ? '。还有 ' + remaining.length + ' 项留在采集清单。' : '。'),
          )
        } else {
          nextRound(queueRoute)
        }
        await reload().catch(() =>
          message.warning('已保存。暂时无法刷新策略列表，请重新打开工作台。'),
        )
        if (alive.current && !keepQueueRoute)
          onDestination({ policyId: result.policy.id, ruleId: result.rule.id })
      } catch (error) {
        if (!alive.current) return
        if (chosen && error instanceof TargetVerificationError) {
          const id = chosen[error.index]?.id
          setItems((old) =>
            old.map((item) => (item.id === id ? { ...item, problem: error.detail } : item)),
          )
        }
        report(fault(error))
      } finally {
        if (alive.current) await stopPreview()
      }
    })
  }

  if (conflict && !connected)
    return (
      <div className="unit">
        <div className="line">
          <h2>
            <Scan size={18} /> 屏蔽设置
          </h2>
          <button className="link" onClick={() => onDestination({})}>
            取消关联
          </button>
        </div>
        <p role="alert" className="note caution">
          {conflict.message}
        </p>
        {conflict.original && (
          <Button
            type="primary"
            loading={openingOriginal}
            disabled={page.loading}
            onClick={() => openOriginal(conflict.original!)}
          >
            打开原网址
          </Button>
        )}
      </div>
    )

  const roundProps = {
    page,
    sharedRoute,
    collectionSize: items.length,
    fixedDestination: items.some((item) => !!item.entry.id),
    saving: pending,
    onCollection: openCollection,
    onConfirm: confirm,
  }
  const checked = items.filter((item) => selected.has(item.id))
  const sharedAffected =
    checked.length && sharedRoute.scope === 'all'
      ? affected(
          { route: sharedRoute, targets: checked.map((item) => item.entry), active: 0 },
          data,
        )
      : []
  return (
    <>
      <div className="capture-round" hidden={screen !== 'capture'}>
        <Round
          key={seed.version}
          {...roundProps}
          initial={seed.board}
          shown={screen === 'capture'}
          saved={saved}
          onDirty={setDirty}
          onSaveDirect={(board, shown, onError) => save(board, undefined, onError, shown)}
          onDiscard={() => {
            if (seed.board.targets.some((entry) => entry.id)) onDestination({})
            nextRound()
          }}
        />
      </div>
      {screen === 'edit' && editing && (
        <Round
          key={editing.id}
          {...roundProps}
          initial={{ route: sharedRoute, targets: [editing.entry], active: 0 }}
          shown
          editing
          onDiscard={openCollection}
        />
      )}
      {screen === 'collection' && (
        <CaptureCollection
          items={items}
          selected={selected}
          disabled={page.loading || pending}
          pending={pending}
          message={feedback}
          error={problem}
          sharedImpact={sharedAffected.length}
          onBack={() => setScreen('capture')}
          onToggle={toggle}
          onToggleAll={() =>
            setSelected(
              selected.size === items.length ? new Set() : new Set(items.map(({ id }) => id)),
            )
          }
          onEdit={edit}
          onRemove={remove}
          onSave={saveChecked}
        />
      )}
    </>
  )
}

function Round({
  page,
  initial,
  sharedRoute,
  shown,
  editing = false,
  saved,
  collectionSize,
  fixedDestination,
  saving,
  onDirty,
  onDiscard,
  onCollection,
  onConfirm,
  onSaveDirect,
}: {
  page: ViewState
  initial: Board
  sharedRoute: Route
  shown: boolean
  editing?: boolean
  saved?: Saved
  collectionSize: number
  fixedDestination: boolean
  saving: boolean
  onDirty?: (value: boolean) => void
  onDiscard: () => void
  onCollection: () => void
  onConfirm: (board: Board, count: number) => void
  onSaveDirect?: (board: Board, shown: Check, report: (detail: string) => void) => void
}) {
  const { url } = page
  const { perform, pending } = useAction()
  const [history, record] = useState<History>(() => ({
    present: initial,
    past: [],
    future: [],
  }))
  const [collapsed, collapse] = useState(false)
  const [picking, select] = useState<PickKind>()
  const [error, report] = useState('')
  const board = history.present
  const { route, targets } = board
  const entry = targets[0]
  const alive = useRef(true)
  const pickRequest = useRef<{ kind: PickKind; board: Board }>()
  const roundVersion = useRef(0)
  const previousRoute = useRef(sharedRoute)
  const hasDraft = !!entry || !!history.past.length || !!history.future.length
  function apply(next: Board, editing?: string) {
    report('')
    record((h) => commit(h, next, editing))
  }
  const chat = useAssistant(board, url, apply, !shown || !!page.loading, !!picking)
  const { verification } = chat
  const readOnly = chat.thinking || pending || saving || !!picking || !!page.loading
  const busy = hasDraft || !!picking || pending || saving || chat.thinking

  useEffect(() => {
    onDirty?.(busy)
  }, [busy, onDirty])
  useEffect(() => {
    const previous = previousRoute.current
    previousRoute.current = sharedRoute
    if (dequal(previous, sharedRoute)) return
    const rebase = (value: Board) =>
      dequal(value.route, previous) ? { ...value, route: sharedRoute } : value
    record((old) => ({
      ...old,
      present: rebase(old.present),
      past: old.past.map(rebase),
      future: old.future.map(rebase),
    }))
  }, [sharedRoute])
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // The same URL may reload while editing. Keep its configuration and history,
  // but discard references and pending operations from the previous document.
  useLayoutEffect(() => {
    roundVersion.current++
    if (page.loading || !shown) stopPicking()
  }, [board, page.loading, shown])
  useEffect(() => {
    if (!picking) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopPicking()
    }
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('keydown', escape)
      void invoke('capture.cancel').catch(() => {})
    }
  }, [picking])

  function stopPicking() {
    pickRequest.current = undefined
    select(undefined)
  }

  function start(kind: PickKind) {
    if (readOnly || pickRequest.current || (kind === 'reference' && !chat.canPickReference)) return
    const request = { kind, board }
    pickRequest.current = request
    report('')
    if (kind === 'target') collapse(false)
    select(kind)
    void perform(async () => {
      try {
        await stopPreview()
        if (alive.current && pickRequest.current === request) await invoke('capture.pick')
      } catch (e) {
        if (pickRequest.current !== request) return
        stopPicking()
        report(fault(e))
      }
    })
  }
  useWire<PickedTarget>('capture.picked', (picked) => {
    const request = pickRequest.current
    if (!shown || !request || page.loading) return
    stopPicking()
    if (request.board !== board) return
    if (request.kind === 'reference') {
      if (!chat.resumeWithReference(picked)) report('参考元素无法继续当前追问，请重新描述。')
      return
    }
    apply({ ...board, targets: [pickedEntry(picked, entry)], active: 0 })
  })
  useWire('capture.cancelled', stopPicking)
  useWire<{ reason: string }>('capture.error', (event) => {
    if (!pickRequest.current) return
    stopPicking()
    report(pickErrors[event.reason] ?? '未能读取目标，请展开对应区域再点选。')
  })

  function confirmCurrent() {
    const check = verification.valid
    if (!shown || readOnly || !check) return
    const fingerprint = check.fingerprints[board.active]
    const count = verification.count ?? 0
    if (!fingerprint.target.popup) {
      onConfirm(board, count)
      return
    }
    const version = roundVersion.current
    const isCurrent = () => alive.current && roundVersion.current === version
    void perform(async () => {
      try {
        await openedEvidence(fingerprint, check.evidenceIds?.[board.active], url)
      } catch (error) {
        if (isCurrent()) {
          report(fault(error))
          verification.retry()
        }
        return
      }
      if (isCurrent()) onConfirm(board, count)
    })
  }

  function renderSettings() {
    if (!entry || picking === 'target')
      return (
        <Guide
          url={url}
          disabled={readOnly}
          error={error}
          saved={!busy ? saved : undefined}
          start={() => start('target')}
          cancel={picking === 'target' ? stopPicking : undefined}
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
              : verification.popups?.[0] === 'closed'
                ? '开启后回到原按钮，悬停展开面板查看效果'
                : '仅在当前页预览所选目标的' + masks[entry.mask] + '效果'
        }
        onClick={() => void perform(() => verification.toggle(0))}
      >
        {verification.masked ? '退出预览' : '预览屏蔽'}
      </Button>
    )
    if (collapsed)
      return (
        <div className="line">
          <button className="cap-summary flex" title="展开配置" onClick={() => collapse(false)}>
            <strong>{entry.name || '未命名目标'}</strong>
            <small>
              {requiresCandidateChoice(entry.fields)
                ? '匹配范围待确认'
                : matchLabel(toTarget(entry).fingerprint)}{' '}
              · {masks[entry.mask]} · {route.ruleName}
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
            pick={() => start('target')}
            fixedDestination={fixedDestination}
            collectionSize={collectionSize}
            layer={(id) =>
              void perform(async () => {
                const version = roundVersion.current
                const pick = await invoke<PickedTarget>('capture.layer', { id })
                if (!alive.current || version !== roundVersion.current) return
                apply(changeEntry(board, pickedEntry(pick, entry)))
              })
            }
          />
        </fieldset>
      </ConfigProvider>
    )
  }
  return (
    <div className="cap-workbench">
      <header className="panel-title">
        <h2>
          <Scan size={17} />
          {editing ? '编辑清单目标' : hasDraft ? '当前目标' : '采集目标'}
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
          {(editing || hasDraft || chat.messages.length > 0) && !picking && (
            <button className="link" disabled={readOnly} onClick={onDiscard}>
              {editing ? '取消修改' : hasDraft ? '放弃草稿' : '清空对话'}
            </button>
          )}
          {!editing && (
            <Button
              size="small"
              icon={<ListChecks size={14} />}
              disabled={readOnly}
              data-testid="open-collection"
              onClick={onCollection}
            >
              采集清单 {collectionSize}
            </Button>
          )}
        </div>
      </header>
      <Split collapsed={collapsed && !!entry && picking !== 'target'} settings={renderSettings()}>
        <Conversation
          chat={chat}
          disabled={pending || saving || !!page.loading || !!picking}
          targetName={entry ? entry.name.trim() || '未命名目标' : undefined}
          pickingReference={picking === 'reference'}
          onReference={() => (picking === 'reference' ? stopPicking() : start('reference'))}
        />
      </Split>
      {entry && picking !== 'target' && (
        <Footer
          board={board}
          url={url}
          readOnly={readOnly}
          error={error}
          verification={verification}
          apply={apply}
          editing={editing}
          sharedChange={collectionSize > 0 && !dequal(sharedRoute, route)}
          collectionFull={!editing && collectionSize >= MAX_TARGETS}
          saving={saving}
          confirm={confirmCurrent}
          saveDirect={
            onSaveDirect &&
            (() => {
              if (shown && !readOnly && verification.valid)
                onSaveDirect(board, verification.valid, (detail) => {
                  report(detail)
                  if (detail) verification.retry()
                })
            })
          }
        />
      )}
    </div>
  )
}
