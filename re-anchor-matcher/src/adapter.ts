import type { Delta, DomRoot, LocalRootAdapter, MatchResult, Mode, NodeRef, Plan } from './types.js'
import { evaluate } from './resolve.js'
import { RowCache } from './row-cache.js'

type Listener = (records: MutationRecord[]) => void
const hubs = new WeakMap<DomRoot, { observer: MutationObserver; listeners: Set<Listener> }>()
function listen(root: DomRoot, listener: Listener) {
  let hub = hubs.get(root)
  if (!hub) {
    const listeners = new Set<Listener>()
    const observer = new MutationObserver(records => {
      for (const receive of [...listeners]) receive(records)
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
    hubs.set(root, hub = { observer, listeners })
  }
  hub.listeners.add(listener)
  return () => {
    if (hub.listeners.delete(listener) && !hub.listeners.size) {
      hub.observer.disconnect()
      hubs.delete(root)
    }
  }
}
function id() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function createDOMAdapter(base: DomRoot, options: { epoch?: string } = {}): LocalRootAdapter {
  const epoch = options.epoch || id()
  const refs = new WeakMap<Element, NodeRef>()
  const handles = new Map<string, WeakRef<Element>>()
  const cleanup = new FinalizationRegistry<string>(token => handles.delete(token))
  const ids = new WeakMap<Node, string>()
  let serial = 0, revision = 0
  function ref(node: Element) {
    const root = node.getRootNode()
    if (!ids.has(root)) ids.set(root, id())
    const rootId = ids.get(root)!
    const current = refs.get(node)
    if (current && current.rootId === rootId) return current
    const value = Object.freeze({ rootId, epoch, token: String(++serial) })
    refs.set(node, value)
    handles.set(value.token, new WeakRef(node))
    cleanup.register(node, value.token)
    return value
  }
  function resolve(reference: NodeRef) {
    const el = handles.get(reference.token)?.deref()
    return el?.isConnected && epoch === reference.epoch && ids.get(el.getRootNode()) === reference.rootId &&
      refs.get(el)?.token === reference.token ? el : null
  }
  function query(plan: Plan, mode: Mode): MatchResult {
    return evaluate(plan, base, mode, epoch, revision, ref).result
  }
  function observe(plan: Plan, callback: (delta: Delta) => void) {
    let sequence = 0, previous: MatchResult | undefined
    const cache = RowCache.forPlan(plan)
    let stopped = false, queued = false
    const subscriptions = new Map<DomRoot, () => void>()
    const doc = base.ownerDocument ?? base as Document
    const view = doc.defaultView
    const refresh = () => {
      if (queued || stopped) return
      queued = true
      queueMicrotask(scan)
    }
    const invalidate: Listener = records => {
      if (records.some(r => r.type !== 'attributes' || plan.attributes.includes(r.attributeName || ''))) {
        cache?.invalidate(records)
        refresh()
      }
    }
    const reset = () => { cache?.reset(); refresh() }
    function scan() {
      if (stopped) return
      queued = false
      if (previous) revision++
      const { result, roots } = evaluate(plan, base, 'live', epoch, revision, ref, undefined, cache)
      for (const [root, release] of subscriptions) {
        if (!roots.includes(root)) { release(); subscriptions.delete(root) }
      }
      for (const root of roots) if (!subscriptions.has(root)) subscriptions.set(root, listen(root, invalidate))
      const before = new Set(previous?.targets)
      const next = new Set(result.targets)
      const added = result.targets.filter(n => !before.has(n))
      const removed = previous?.targets.filter(n => !next.has(n)) ?? []
      const changed = previous?.decision !== result.decision || previous?.source !== result.source ||
        previous?.reasonCode !== result.reasonCode || JSON.stringify(previous?.missingUnits) !== JSON.stringify(result.missingUnits)
      previous = result
      if (changed || added.length || removed.length) callback({ sequence: ++sequence, added, removed, current: result })
    }
    scan()
    let url = view?.location.href
    // attachShadow and pushState need not cause a mutation. Poll only the URL,
    // plus unresolved root chains; normal DOM updates are event driven.
    const timer = setInterval(() => {
      if (url !== view?.location.href || previous?.reasonCode === 'ROOT_UNAVAILABLE') {
        url = view?.location.href
        reset()
      }
    }, 500)
    for (const name of ['load', 'popstate', 'hashchange', 'resize', 'transitionend', 'animationend']) {
      view?.addEventListener(name, reset, true)
    }
    return () => {
      stopped = true
      clearInterval(timer)
      for (const release of subscriptions.values()) release()
      subscriptions.clear()
      for (const name of ['load', 'popstate', 'hashchange', 'resize', 'transitionend', 'animationend']) {
        view?.removeEventListener(name, reset, true)
      }
    }
  }
  return {
    query, resolve, observe,
    checkTarget(plan, path) {
      const own = path.find(node => (node as Element)?.nodeType === 1) as Element | undefined
      if (!own) return 'exclude'
      const { result } = evaluate(plan, base, 'live', epoch, revision, ref, own)
      if (result.targets.some(n => path.includes(resolve(n)!))) return 'match'
      return ['uncertain', 'unavailable'].includes(result.decision) ? 'uncertain' : 'exclude'
    }
  }
}
