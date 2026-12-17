import {
  compile,
  layoutSize,
  type FingerprintV1,
  type LocalRootAdapter,
  type Plan,
} from '@re-anchor/matcher'
import type { Mask } from '../../contracts/policy'
import type { Guard } from './wire'
import { describe } from './evidence'
import type { overlay } from './overlay'

const priority: Record<Mask, number> = { transparent: 0, blur: 1, overlay: 2 }
const previewId = ':preview'
type Active = {
  guard: Guard
  matched: boolean
  plan: Plan
  nodes: Element[]
  stop: () => void
}

function parentOf(el: Element): Element | null {
  return el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null
}

function maskedParent(el: Element, masks: Map<Element, Mask>) {
  for (let parent = parentOf(el); parent; parent = parentOf(parent))
    if (masks.has(parent)) return true
  return false
}

/** 先合并同一节点的强度，再消除父级下的子目标，保留所有规则订阅以支持即时恢复。 */
function coalesce(states: Active[]) {
  const masks = new Map<Element, Mask>()
  for (const { nodes, guard } of states)
    for (const node of nodes) {
      const old = masks.get(node)
      if (!old || priority[guard.mask] > priority[old]) masks.set(node, guard.mask)
    }
  for (const node of masks.keys()) if (maskedParent(node, masks)) masks.delete(node)
  return masks
}

export function policyGuards(
  adapter: LocalRootAdapter,
  display: ReturnType<typeof overlay>,
  report: (type: string, payload: unknown) => void,
  refreshFrames: () => void,
) {
  const active = new Map<string, Active>()
  let masks = new Map<Element, Mask>()
  let policyMasks = masks
  let coveredByFrame = false
  let lastStatus: string | undefined
  let queued = false
  function blocked(node: Element) {
    return coveredByFrame || masks.has(node) || (masks.size > 0 && maskedParent(node, masks))
  }
  function policyBlocked(node: Element) {
    return (
      coveredByFrame ||
      policyMasks.has(node) ||
      (policyMasks.size > 0 && maskedParent(node, policyMasks))
    )
  }
  function update() {
    queued = false
    const states = [...active.values()]
    masks = coveredByFrame ? new Map() : coalesce(states)
    policyMasks =
      !coveredByFrame && active.has(previewId)
        ? coalesce(states.filter(({ guard }) => guard.id !== previewId))
        : masks
    const ids: string[] = []
    const groups: Element[][] = []
    const popups = new Set<Element>()
    for (const state of states) {
      // 合并的只有画面。父级覆盖或更强的屏蔽方式抢占任一成员时，仍逐个绘制。
      const group = state.plan.bundle.target.layoutGroup
      if (
        group &&
        state.matched &&
        state.nodes.length === layoutSize(group) &&
        state.nodes.every((node) => masks.get(node) === state.guard.mask)
      )
        groups.push(state.nodes)
      if (state.plan.bundle.target.popup) for (const node of state.nodes) popups.add(node)
      if (state.guard.id === previewId) continue
      if (state.nodes.some((n) => masks.has(n))) ids.push(state.guard.id)
    }
    display.watch(masks, groups, popups)
    refreshFrames()
    const status = JSON.stringify(ids)
    if (lastStatus !== status) {
      report('policy.status', { ids })
      lastStatus = status
    }
  }
  function schedule() {
    if (!queued) {
      queued = true
      queueMicrotask(update)
    }
  }

  function add(guard: Guard) {
    const plan = compile(guard.fingerprint)
    const state: Active = { guard, matched: false, nodes: [], plan, stop: () => {} }
    state.stop = adapter.observe(plan, (delta) => {
      state.matched = delta.current.decision === 'matched'
      state.nodes = delta.current.targets
        .map((ref) => adapter.resolve(ref))
        .filter((el): el is Element => !!el)
      if (guard.id === previewId) {
        const { report: result } = describe(delta.current, adapter, plan.bundle)
        report('matcher.changed', {
          ...result,
          added: delta.added.length,
          removed: delta.removed.length,
        })
      }
      schedule()
    })
    active.set(guard.id, state)
  }

  function remove(id: string) {
    active.get(id)?.stop()
    active.delete(id)
  }

  function apply(guards: Guard[]) {
    const byId = new Map(guards.filter((g) => g.enabled !== false).map((g) => [g.id, g]))
    for (const [id, { guard }] of active) {
      if (id === previewId) continue
      const next = byId.get(id)
      if (
        next &&
        next.revision === guard.revision &&
        next.mask === guard.mask &&
        JSON.stringify(next.fingerprint) === JSON.stringify(guard.fingerprint)
      ) {
        byId.delete(id)
      } else remove(id)
    }
    // 每次宿主同步策略后报告当前结果。后续 DOM 变化只报告实际生效集合的变化。
    lastStatus = undefined
    for (const guard of byId.values()) {
      try {
        add(guard)
      } catch {
        report('policy.error', { id: guard.id, reason: 'INVALID_RULE' })
      }
    }
    schedule()
  }

  function preview(fingerprint?: FingerprintV1, mode: Mask = 'overlay') {
    remove(previewId)
    schedule()
    if (fingerprint)
      add({
        id: previewId,
        revision: 0,
        enabled: true,
        mask: mode,
        fingerprint,
      })
    return { enabled: !!fingerprint }
  }

  function frameCover(next: boolean) {
    if (coveredByFrame === next) return
    coveredByFrame = next
    schedule()
  }

  function intercept(event: Event, path: EventTarget[]) {
    if (coveredByFrame) return true
    if (!active.size) return false
    if (path.some((node) => masks.has(node as Element))) return true
    // 同一 JS 任务内同步插入及触发 click 时，观察器还来不及投递新增节点。
    if (!event.isTrusted && ['click', 'submit', 'beforeinput'].includes(event.type)) {
      for (const { plan } of active.values()) {
        if (adapter.checkTarget(plan, path) === 'match') return true
      }
    }
    return false
  }
  return { apply, preview, blocked, policyBlocked, intercept, frameCover }
}
