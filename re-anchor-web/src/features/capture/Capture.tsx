/**
 * 本文件职责：作为「浏览与采集」右侧采集工作台主入口，按页面 URL 隔离采集会话（Session），管理多轮采集清单（CaptureCollection）与单轮配置/AI 对话编辑器（Round）。
 * 在界面/业务链路中的位置：位于 src/features/capture/，由 Studio 在浏览器右侧面板中挂载，串联点选、AI 协助、实时核验、清单暂存与原子提交全链路。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dequal } from 'dequal/lite'
import { Button, ConfigProvider } from 'antd'
import { ChevronDown, ChevronUp, Eye, EyeOff, ListChecks, Redo2, Scan, Undo2 } from 'lucide-react'
import { fault, stopPreview } from '../../lib/bridge'
import type { Destination, PickedTarget } from '../../lib/contracts'
import { useWire, useAction, useStudio } from '../../shared/hooks/useStudio'
import { captureConflict, masks, matchLabel } from '../../shared/utils/rules'
import type { ViewState } from '../studio/components/Browser'
import { Conversation, useAssistant } from './components/Analyze'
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
} from './model/board'
import {
  CaptureCollection,
  type CaptureCollectionItem as CollectionItem,
} from './components/Collection'
import { Configuration } from './components/Configuration'
import { Guide } from './components/Guide'
import { BlockPage } from './components/BlockPage'
import { Footer } from './components/Footer'
import { requiresCandidateChoice } from './model/plan'
import { publishSelection, TargetVerificationError, type Saved } from './services/publish'
import { Split } from './components/Split'
import { openedEvidence, type Check } from './services/verification'
import { tabInvoke } from './services/scope'

type Props = { page: ViewState; onDestination: (d: Destination) => void }

/**
 * 采集面板顶层壳组件。
 * 使用 `key={page.url}` 挂载 Session，确保每当内置浏览器切换到不同网址时彻底重置草稿、清单与对话状态，避免跨页串稿。
 *
 * @param props.page 当前内置浏览器页面状态
 * @param props.onDestination 更新工作台当前保存去向的回调
 */
export function Capture({ page, onDestination }: Props) {
  const { envId, data, destination, tabId, tabActive, tabActivation } = useStudio()
  const { perform, pending } = useAction()
  const conflict = captureConflict(data, page.url, destination)
  return (
    <Session
      key={(tabId ?? '') + ':' + page.url}
      page={page}
      onDestination={onDestination}
      conflict={conflict}
      openOriginal={(url) => {
        if (tabActive !== false)
          void perform(() => tabInvoke(tabId, 'view.navigate', { envId, url }, tabActivation))
      }}
      openingOriginal={pending}
    />
  )
}

/** 单个采集清单最多允许暂存的屏蔽目标数量上限。 */
const MAX_TARGETS = 32

/** 桌面扩展点选失败错误码到中文提示文案的映射。 */
const pickErrors: Record<string, string> = {
  SENSITIVE_CONTROL: '该输入框不支持采集，请改选上级区域。',
  POPUP_UNVERIFIED: '未能确认整个浮层。请将鼠标移入已展开的面板重试，或点选面板中的独立控件。',
  OBSCURED_TARGET: '这里已被屏蔽。请在访问策略中停用对应目标，再重新点选。',
}

/** 驱动采集主回合（Round）重置的种子对象（递增 version 强制重新挂载新一轮画板与对话）。 */
type Seed = { version: number; board: Board }

/** 采集面板内三种子视图：capture 主采集轮、collection 采集清单、edit 清单条目回炉编辑。 */
type Screen = 'capture' | 'collection' | 'edit'

/** 网页点选模式类型：target 选取要屏蔽的目标，reference 响应 AI 澄清点选参考元素。 */
type PickKind = 'target' | 'reference'

/**
 * 绑定到单一网页 URL 的完整采集会话组件。
 * 负责维护跨轮次共享的保存路由（sharedRoute）、多目标暂存清单（items）、归属冲突提示以及单条/批量发布逻辑。
 */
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
  const { envId, data, destination, lock, reload, tabId, tabActive, tabActivation } = useStudio()
  const activeTab = tabActive !== false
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
  // 存活标志与文档重载版本号：用于保护异步发布过程，防止同 URL 刷新或卸载后回写旧状态/提交脏快照
  const alive = useRef(true)
  const activeTabRef = useRef(activeTab)
  const documentVersion = useRef(0)
  const saving = pending || openingOriginal
  const busy = dirty || items.length > 0 || screen === 'edit' || saving

  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useLayoutEffect(() => {
    activeTabRef.current = activeTab
    documentVersion.current++
  }, [page.loading, activeTab, tabActivation])

  // 当存在未保存草稿、清单待保存项或提交请求时，向工作台申请锁定导航与退出账号操作
  useLayoutEffect(() => {
    lock((busy && (connected || !conflict)) || saving, saving)
    return () => lock(false, false)
  }, [lock, busy, saving, connected, conflict?.message])

  // 若初始存在归属冲突而用户点击「取消关联」或原页面变得匹配规则，自动解除拦截并重建初始画板
  useEffect(() => {
    if (!conflict && !connected) {
      const board = initialBoard(data, url, destination)
      setSharedRoute(board.route)
      setSeed((old) => ({ version: old.version + 1, board }))
      setConnected(true)
    }
  }, [conflict?.message, connected, data, url, destination])

  /** 结束当前轮次，基于最新共享路由开启一轮空白采集画板与全新 AI 对话。 */
  function nextRound(route = sharedRoute) {
    setDirty(false)
    setSeed((old) => ({ version: old.version + 1, board: { route, targets: [], active: 0 } }))
  }

  /** 切换到采集清单视图并清空单条编辑上下文。 */
  function openCollection() {
    setScreen('collection')
    setEditing(undefined)
    setProblem('')
  }

  /** 将当前核验通过的单条目标加入采集清单（或在编辑模式下覆盖原清单条目），同时同步更新清单共享路由。 */
  function confirm(board: Board, count: number) {
    if (!activeTab || board.targets.length !== 1 || page.loading || pending) return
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

  /** 切换采集清单中某一条目的勾选状态。 */
  function toggle(id: string) {
    setSelected((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 将指定条目从采集清单与已选集合中移出。 */
  function remove(id: string) {
    setItems((old) => old.filter((item) => item.id !== id))
    setSelected((old) => new Set([...old].filter((value) => value !== id)))
    setFeedback('')
    setProblem('')
  }

  /** 从采集清单进入指定条目的回炉编辑界面。 */
  function edit(id: string) {
    const item = items.find((row) => row.id === id)
    if (!activeTab || !item || pending) return
    setEditing(item)
    setScreen('edit')
    setProblem('')
  }

  /** 汇总采集清单中所有已勾选项，按共享路由发起批量核验与原子保存。 */
  function saveChecked() {
    const chosen = items.filter((item) => selected.has(item.id))
    if (!chosen.length) return
    save({ route: sharedRoute, targets: chosen.map((item) => item.entry), active: 0 }, chosen)
  }

  /**
   * 统一处理「单条直接保存」与「采集清单勾选批量保存」。
   * 包含路由前置校验、文档版本防漂移校验、保留清单剩余项路由一致性处理及单条失败原因回写。
   */
  function save(
    board: Board,
    chosen?: CollectionItem[],
    report: (detail: string) => void = setProblem,
    shown?: Check,
  ) {
    if (!activeTab || page.loading || pending || (!chosen && board.targets.length !== 1)) return
    const issue = routeProblem(board, data, url)
    if (issue) {
      report(issue)
      return
    }
    const epoch = documentVersion.current
    const isCurrent = () =>
      alive.current && activeTabRef.current && epoch === documentVersion.current
    setFeedback('')
    report('')
    void perform(async () => {
      try {
        const result = await publishSelection(
          envId,
          url,
          board,
          isCurrent,
          shown,
          tabId,
          tabActivation,
        )
        if (!alive.current) return
        const submitted = new Set(chosen?.map((item) => item.id))
        const remaining = items.filter((item) => !submitted.has(item.id))
        // 若清单里还有未提交项，且本次直接保存改到了别的路由、或生成了新规则而清单里尚有绑定旧规则的既有目标，
        // 则保留清单原先的 sharedRoute，仅在同规则正则变更时同步最新 expectedPattern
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
        // 清单批量保存时若某条复核失败，将精确失败原因挂到对应条目上标黄提示
        if (chosen && error instanceof TargetVerificationError) {
          const id = chosen[error.index]?.id
          setItems((old) =>
            old.map((item) => (item.id === id ? { ...item, problem: error.detail } : item)),
          )
        }
        report(fault(error))
      } finally {
        if (isCurrent()) await stopPreview(tabId, tabActivation)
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
            disabled={!activeTab || page.loading}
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
          disabled={!activeTab || page.loading || pending}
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

/**
 * 单轮目标采集与编辑工作区组件。
 * 统一承载撤销/重做历史栈、网页点选（目标或 AI 参考元素）生命周期、AI 对话助手、层级切换以及「加入清单」前浮层证据复核。
 */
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
  const { tabId, tabActive, tabActivation, destination } = useStudio()
  const visibleTab = tabActive !== false
  const active = shown && visibleTab
  const { url } = page
  const { perform, pending } = useAction()
  const [history, record] = useState<History>(() => ({
    present: initial,
    past: [],
    future: [],
  }))
  const [collapsed, collapse] = useState(false)
  const [picking, select] = useState<PickKind>()
  const [blockingPage, setBlockingPage] = useState(false)
  const [error, report] = useState('')
  const board = history.present
  const { route, targets } = board
  const entry = targets[0]
  const alive = useRef(true)
  // 正在进行的点选请求凭证：包含点选用途与发起时的画板引用，防止过期点选结果污染已变更的画板
  const pickRequest = useRef<{ kind: PickKind; board: Board }>()
  // 回合内状态版本号：画板变更、页面刷新或面板隐藏时递增，用于废止在途层级查询或浮层证据复核
  const roundVersion = useRef(0)
  const previousActivation = useRef(tabActivation)
  const previousRoute = useRef(sharedRoute)
  const hasDraft = !!entry || !!history.past.length || !!history.future.length

  function apply(next: Board, editing?: string) {
    report('')
    record((h) => commit(h, next, editing))
  }
  const chat = useAssistant(
    board,
    url,
    apply,
    !active || !!page.loading,
    !!picking,
    shown && !visibleTab && !page.loading,
  )
  const { verification } = chat
  const readOnly = !active || chat.thinking || pending || saving || !!picking || !!page.loading
  const hasConversation = chat.messages.length > 0 || !!chat.input.trim()
  const busy = hasDraft || hasConversation || !!picking || pending || saving || chat.thinking

  useEffect(() => {
    onDirty?.(busy)
  }, [busy, onDirty])

  // 当清单或其他编辑轮次更新了 sharedRoute 时，将本轮历史栈中仍沿用旧共享路由的快照同步变基，避免撤销回退到过期规则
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

  // 编辑期间同一网址可能发生刷新：保留用户配置与撤销历史，但递增版本号并中止上一文档遗留的点选与在途异步操作
  useLayoutEffect(() => {
    roundVersion.current++
    const switched = previousActivation.current !== tabActivation
    previousActivation.current = tabActivation
    if (page.loading || !active || switched) stopPicking()
  }, [board, page.loading, active, tabActivation])

  // 进入网页点选模式时监听 Esc 快捷键退出，并在退出或卸载时通知扩展取消点选叠加层
  useEffect(() => {
    if (!picking) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopPicking()
    }
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('keydown', escape)
      void tabInvoke(tabId, 'capture.cancel', undefined, tabActivation).catch(() => {})
    }
  }, [picking, tabId, tabActivation])

  /** 清除本地点选请求凭证并退出点选态（其清理 effect 会同步通知扩展关闭点选器）。 */
  function stopPicking() {
    pickRequest.current = undefined
    select(undefined)
  }

  /** 启动网页元素点选（支持常规屏蔽目标点选或 AI 澄清所需的参考元素点选）。 */
  function start(kind: PickKind) {
    if (readOnly || pickRequest.current || (kind === 'reference' && !chat.canPickReference)) return
    const request = { kind, board }
    pickRequest.current = request
    report('')
    if (kind === 'target') collapse(false)
    select(kind)
    void perform(async () => {
      try {
        await stopPreview(tabId, tabActivation)
        if (alive.current && pickRequest.current === request)
          await tabInvoke(tabId, 'capture.pick', undefined, tabActivation)
      } catch (e) {
        if (pickRequest.current !== request) return
        stopPicking()
        report(fault(e))
      }
    })
  }

  // 订阅桌面扩展回传的点选完成、取消与点选错误事件
  useWire<PickedTarget>('capture.picked', (picked) => {
    const request = pickRequest.current
    if (!active || !request || page.loading) return
    stopPicking()
    if (request.board !== board) return
    if (request.kind === 'reference') {
      if (!chat.resumeWithReference(picked)) report('参考元素无法继续当前追问，请重新描述。')
      return
    }
    const next = { ...board, targets: [pickedEntry(picked, entry)], active: 0 }
    apply(next)
  })
  useWire('capture.cancelled', stopPicking)
  useWire<{ reason: string }>('capture.error', (event) => {
    if (!pickRequest.current) return
    stopPicking()
    report(pickErrors[event.reason] ?? '未能读取目标，请展开对应区域再点选。')
  })

  /**
   * 确认当前目标并加入采集清单（或更新清单项）。
   * 静态目标可直接入单；悬浮面板目标必须额外复核一次展开态认证证据（openedEvidence），确认现场仍未失效后才允许入单。
   */
  function confirmCurrent() {
    const check = verification.valid
    if (!active || readOnly || !check) return
    const fingerprint = check.fingerprints[board.active]
    const count = verification.count ?? 0
    if (!fingerprint.target?.popup) {
      onConfirm(board, count)
      return
    }
    const version = roundVersion.current
    const isCurrent = () => alive.current && roundVersion.current === version
    void perform(async () => {
      try {
        await openedEvidence(
          fingerprint,
          check.evidenceIds?.[board.active],
          url,
          tabId,
          tabActivation,
        )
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

  /** 根据当前草稿、点选及折叠状态渲染下方设置区（引导卡 / 折叠摘要行 / 完整表单）。 */
  function renderSettings() {
    if (!entry || picking === 'target')
      return (
        <Guide
          url={url}
          blockPage={() => setBlockingPage(true)}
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
            blockPage={editing ? undefined : () => setBlockingPage(true)}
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
                const pick = await tabInvoke<PickedTarget>(
                  tabId,
                  'capture.layer',
                  { id },
                  tabActivation,
                )
                if (!alive.current || version !== roundVersion.current) return
                const next = changeEntry(board, pickedEntry(pick, entry))
                apply(next)
              })
            }
          />
        </fieldset>
      </ConfigProvider>
    )
  }
  return (
    <div className="cap-workbench">
      {blockingPage && (
        <BlockPage
          page={page}
          preferred={destination.policyId}
          close={() => setBlockingPage(false)}
          disabled={readOnly}
          hasDraft={hasDraft || hasConversation || collectionSize > 0}
        />
      )}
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
          {(editing || hasDraft || hasConversation) && !picking && (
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
          disabled={!active || pending || saving || !!page.loading || !!picking}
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
              if (active && !readOnly && verification.valid)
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
