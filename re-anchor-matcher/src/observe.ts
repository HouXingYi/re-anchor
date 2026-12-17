import { evaluate, type Evaluation } from './resolve.js'
import { RowCache } from './row-cache.js'
import type { Delta, DomRoot, MatchResult, Plan } from './types.js'

const refreshEvents = [
  'DOMContentLoaded',
  'load',
  'popstate',
  'hashchange',
  'resize',
  'transitionend',
  'animationend',
]
const popupEvents = ['pointerover', 'pointerout', 'focusin', 'focusout', 'toggle'] as const
type DocumentContext = Pick<Evaluation, 'base' | 'epoch' | 'reference' | 'revision'>

type Listener = (records: MutationRecord[]) => void
const hubs = new WeakMap<DomRoot, { observer: MutationObserver; listeners: Set<Listener> }>()
function listen(root: DomRoot, listener: Listener) {
  let hub = hubs.get(root)
  if (!hub) {
    const listeners = new Set<Listener>()
    const observer = new MutationObserver((records) => {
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

export function observePlan(
  plan: Plan,
  context: DocumentContext,
  callback: (delta: Delta) => void,
) {
  const cache = RowCache.forPlan(plan)
  const subscriptions = new Map<DomRoot, () => void>()
  const popupSources = new Set<Element>()
  const doc = context.base.ownerDocument ?? (context.base as Document)
  const view = doc.defaultView
  let previous: MatchResult | undefined
  let sequence = 0
  let stopped = false
  let queued = false

  function refresh() {
    if (queued || stopped) return
    queued = true
    queueMicrotask(scan)
  }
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
  function reset() {
    cache?.reset()
    refresh()
  }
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
  function visibilityBoundary(event: Event) {
    const related = (event as MouseEvent | FocusEvent).relatedTarget as Node | null
    if (related?.nodeType && (event.currentTarget as Element).contains(related)) return
    refresh()
  }

  // Pure CSS hover and focus can change visibility with no mutation. Attach only to
  // the resolved relationship for popup rules and refresh when that boundary is crossed.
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

  function scan() {
    if (stopped) return
    queued = false
    if (previous) context.revision++
    const current = evaluate({ ...context, plan, mode: 'live', cache })
    const { result, roots } = current
    subscribe(roots)
    if (plan.bundle.target.popup) watchPopup(current.popupSources)
    const change = difference(previous, result)
    previous = result
    if (change) callback({ sequence: ++sequence, ...change })
  }
  scan()

  // pushState 和 attachShadow 不一定产生 DOM 变动。正常更新依靠观察器，
  // 轮询只检查 URL 和仍未挂载的根链。
  let url = view?.location.href
  const timer = setInterval(() => {
    if (url !== view?.location.href || previous?.reasonCode === 'ROOT_UNAVAILABLE') {
      url = view?.location.href
      reset()
    }
  }, 500)
  for (const name of refreshEvents) view?.addEventListener(name, reset, true)
  if (plan.bundle.target.popup) view?.addEventListener('scroll', refresh, true)
  return () => {
    stopped = true
    clearInterval(timer)
    for (const release of subscriptions.values()) release()
    subscriptions.clear()
    watchPopup([])
    for (const name of refreshEvents) view?.removeEventListener(name, reset, true)
    if (plan.bundle.target.popup) view?.removeEventListener('scroll', refresh, true)
  }
}
