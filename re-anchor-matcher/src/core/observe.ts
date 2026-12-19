/**
 * @fileoverview 响应式持续观察调度器（Live Plan Observer）。
 *
 * 本文件职责：
 * - 为每个活跃的 DOM 根（`Document` / `ShadowRoot`）建立共享的 `MutationObserver` 分发中心，
 *   避免同一页面挂多条规则时重复创建观察器。
 * - 依据 `Plan.attributes` 过滤无关属性变动，配合 `RowCache` 执行局部行失效，并通过
 *   `queueMicrotask` 合并同一微任务周期内的高频 DOM 变更。
 * - 针对悬浮面板规则，动态在触发器/面板/容器边界挂载悬停、焦点与 popover `toggle` 监听，
 *   捕获纯 CSS `:hover` / `:focus-within` 带来的无 DOM 变更可见性切换。
 * - 结合窗口级生命周期事件与低频 500ms 轮询，兜底 SPA `pushState` 导航和异步 `attachShadow`。
 * - 计算前后两帧的 `MatchResult` 差异（`Delta`），仅在状态或命中集合实质变化时回调。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/dom/adapter.ts` 的 `observe` 方法调用。
 * - 下游：调用 `src/core/resolve.ts`（`evaluate`）执行实时扫描，并驱动 `src/dom/row-cache.ts`
 *   进行行级缓存管理与失效。
 */

import { evaluate, type Evaluation } from './resolve.js'
import { RowCache } from '../dom/row-cache.js'
import type { Delta, DomRoot, MatchResult, Plan } from '../types.js'

/** 需要触发整区缓存重置与重新评估的窗口/布局/路由生命周期事件 */
const refreshEvents = [
  'DOMContentLoaded',
  'load',
  'popstate',
  'hashchange',
  'resize',
  'transitionend',
  'animationend',
]

/** 仅在悬浮面板规则中挂载到关系节点边界上的交互与原生 popover 事件 */
const popupEvents = ['pointerover', 'pointerout', 'focusin', 'focusout', 'toggle'] as const

/** 观察器复用的文档上下文子集（来自 `createDOMAdapter`） */
type DocumentContext = Pick<Evaluation, 'base' | 'epoch' | 'reference' | 'revision'>

/** 单根共享观察中心的变更回调签名 */
type Listener = (records: MutationRecord[]) => void

/**
 * 按 `DomRoot` 复用的共享 `MutationObserver` 注册表。
 * 使用 `WeakMap` 确保文档根卸载后可自动回收，无内存泄漏风险。
 */
const hubs = new WeakMap<DomRoot, { observer: MutationObserver; listeners: Set<Listener> }>()

/**
 * 在指定 DOM 根上注册一个变更监听者，复用同一底层 `MutationObserver`。
 * 当该根下最后一个监听者退订时自动断开观察器并清理映射。
 *
 * @param root 需要监听的 `Document` 或 `ShadowRoot`
 * @param listener 收到 `MutationRecord[]` 批次时的处理函数
 * @returns 取消本次监听的清理函数
 */
function listen(root: DomRoot, listener: Listener) {
  let hub = hubs.get(root)
  if (!hub) {
    const listeners = new Set<Listener>()
    const observer = new MutationObserver((records) => {
      // 快照遍历，防止某个回调内部退订影响本轮其余监听者
      for (const receive of [...listeners]) receive(records)
    })
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
    hubs.set(root, (hub = { observer, listeners }))
  }
  hub.listeners.add(listener)
  return () => {
    if (hub.listeners.delete(listener) && !hub.listeners.size) {
      hub.observer.disconnect()
      hubs.delete(root)
    }
  }
}

/**
 * 对比上一帧与当前帧的评估结果，仅在存在实质差异时返回 `added`/`removed`/`current`。
 *
 * 判定变化的维度包括：`decision`、`source`、`reasonCode`、目标集合增删以及 `missingUnits`。
 */
function difference(previous: MatchResult | undefined, current: MatchResult) {
  const before = new Set(previous?.targets)
  const next = new Set(current.targets)
  const added = current.targets.filter((node) => !before.has(node))
  const removed = previous?.targets.filter((node) => !next.has(node)) ?? []
  if (
    previous?.decision !== current.decision ||
    previous.source !== current.source ||
    previous.reasonCode !== current.reasonCode ||
    added.length ||
    removed.length ||
    JSON.stringify(previous.missingUnits) !== JSON.stringify(current.missingUnits)
  ) {
    return { added, removed, current }
  }
}

/**
 * 启动对单个执行计划的持续观察，并在首帧及后续每次有效变化时通知调用方。
 *
 * @param plan 已编译的不可变执行计划
 * @param context 文档适配器的共享上下文（含 `base`、`epoch`、`reference` 与递增 `revision`）
 * @param callback 差异变更回调
 * @returns 退订函数：停止定时轮询、解绑全部根观察器及窗口/浮层事件监听
 */
export function observePlan(
  plan: Plan,
  context: DocumentContext,
  callback: (delta: Delta) => void,
) {
  // 仅为满足单行独立条件的 `onePerUnit` 规则创建专属行缓存
  const cache = RowCache.forPlan(plan)
  const subscriptions = new Map<DomRoot, () => void>()
  const hasPopup = plan.bundle.schemaVersion === 1 && !!plan.bundle.target.popup
  const isCssV1 = plan.bundle.schemaVersion === 2
  const popupSources = new Set<Element>()
  const doc = context.base.ownerDocument ?? (context.base as Document)
  const view = doc.defaultView
  let previous: MatchResult | undefined
  let sequence = 0
  let stopped = false
  let queued = false

  /** 通过微任务合并同一轮同步变更，避免单次批量 DOM 操作触发多次重复扫描 */
  function refresh() {
    if (queued || stopped) return
    queued = true
    queueMicrotask(scan)
  }

  /** 处理来自共享 MutationObserver 的变动批次：过滤无关属性并触发局部缓存失效 */
  function invalidate(records: MutationRecord[]) {
    const relevant = records.some(
      (record) =>
        record.type !== 'attributes' ||
        plan.attributes.includes(record.attributeName?.toLowerCase() || ''),
    )
    if (!relevant) return
    cache?.invalidate(records)
    refresh()
  }

  /** 在路由、窗口尺寸或动画结束等全局变化后清空行缓存并调度重查 */
  function reset() {
    cache?.reset()
    refresh()
  }

  /** 按本帧实际途经的 `roots` 链动态增减根观察订阅（例如动态挂载或重建的 ShadowRoot） */
  function subscribe(roots: DomRoot[]) {
    for (const [root, release] of subscriptions) {
      if (roots.includes(root)) continue
      release()
      subscriptions.delete(root)
    }
    for (const root of roots) {
      if (!subscriptions.has(root)) subscriptions.set(root, listen(root, invalidate))
    }
  }

  /**
   * 过滤悬浮锚点内部的指针/焦点移动，仅当跨越监听元素边界（或发生无 `relatedTarget` 的 toggle）时刷新。
   */
  function visibilityBoundary(event: Event) {
    const related = (event as MouseEvent | FocusEvent).relatedTarget as Node | null
    if (related?.nodeType && (event.currentTarget as Element).contains(related)) return
    refresh()
  }

  /**
   * 仅针对悬浮面板规则同步绑定关系节点（触发器、面板、容器）的边界事件。
   * 原因：纯 CSS `:hover` / `:focus-within` 切换可见性不会产生任何 `MutationRecord`，
   * 必须通过捕获边界指针/焦点进出与原生 `toggle` 事件才能及时感知开关状态。
   */
  function watchPopup(elements: Element[]) {
    for (const previous of popupSources) {
      if (elements.includes(previous)) continue
      for (const type of popupEvents) previous.removeEventListener(type, visibilityBoundary, true)
      popupSources.delete(previous)
    }
    for (const current of elements) {
      if (popupSources.has(current)) continue
      for (const type of popupEvents) current.addEventListener(type, visibilityBoundary, true)
      popupSources.add(current)
    }
  }

  /** 执行一次 `live` 模式扫描、同步根/浮层监听并在发生实质变化时推送 `Delta` */
  function scan() {
    if (stopped) return
    queued = false
    if (previous) context.revision++
    const current = evaluate({ ...context, plan, mode: 'live', cache })
    const { result, roots } = current
    subscribe(roots)
    if (hasPopup) watchPopup(current.popupSources)
    const change = difference(previous, result)
    previous = result
    if (change) callback({ sequence: ++sequence, ...change })
  }
  // 订阅建立后立即同步执行首帧扫描
  scan()

  // `history.pushState` 和 `attachShadow` 不一定触发宿主上的 MutationObserver。
  // 正常 DOM 变更依靠观察器响应，500ms 低频轮询仅用于兜底检查 URL 切换与尚未挂载的根链。
  let url = view?.location.href
  const timer = setInterval(() => {
    if (url !== view?.location.href || previous?.reasonCode === 'ROOT_UNAVAILABLE') {
      url = view?.location.href
      reset()
    }
  }, 500)
  for (const name of refreshEvents) view?.addEventListener(name, reset, true)
  // 悬浮面板的可见裁剪区受祖先滚动影响，滚动时需刷新重算 `popupBounds`
  if (hasPopup) view?.addEventListener('scroll', refresh, true)
  // CSS-First 规则兼容纯 CSS `:hover` / `:focus-within` 展开的菜单：在文档指针/焦点变化时轻度触发微任务重检
  if (isCssV1) {
    doc.addEventListener('pointerover', refresh, true)
    doc.addEventListener('focusin', refresh, true)
  }

  return () => {
    stopped = true
    clearInterval(timer)
    for (const release of subscriptions.values()) release()
    subscriptions.clear()
    watchPopup([])
    for (const name of refreshEvents) view?.removeEventListener(name, reset, true)
    if (hasPopup) view?.removeEventListener('scroll', refresh, true)
    if (isCssV1) {
      doc.removeEventListener('pointerover', refresh, true)
      doc.removeEventListener('focusin', refresh, true)
    }
  }
}
