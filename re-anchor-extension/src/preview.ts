import {
  compile,
  layoutSize,
  locatePopup,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
  type Plan,
} from '@re-anchor/matcher'
import { localRoot } from './anchors'
import { requiresLogin } from './auth'
import { describe } from './evidence'
import { publicDestination } from './links'
import type { overlay } from './overlay'
import { popupEvidenceIdentity } from './popup-evidence'
import type { Payload } from './wire'

type Preview = {
  plan: Plan
  signature: string
  nodes: Element[]
  group: boolean
}

export function previewSession(
  adapter: LocalRootAdapter,
  display: ReturnType<typeof overlay>,
  onStale: (revision: number) => void,
) {
  let active: Preview[] = []
  let popupSubscriptions: (() => void)[] = []
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const identity = new WeakMap<Element, number>()
  let sequence = 0

  function popupIdentity(plan: Plan, nodes: Element[]) {
    const { scope, target, region } = plan.bundle
    if (!target.popup || !region) return
    try {
      const { trigger, panel, container } = locatePopup(localRoot(scope), target.popup, region.css)
      const anchors = [trigger, panel, container].map((node) => {
        if (!node) return null
        if (!identity.has(node)) identity.set(node, ++sequence)
        return identity.get(node)
      })
      return [
        location.href,
        ...anchors,
        trigger && popupEvidenceIdentity(trigger, 'trigger'),
        ...nodes.map((node) => popupEvidenceIdentity(node, node === panel ? 'panel' : 'target')),
      ]
    } catch {
      return null
    }
  }

  function evaluate(plan: Plan) {
    const result = adapter.query(plan, 'verify')
    const { nodes, report } = describe(result, adapter, plan.bundle)
    // 不比较耗时、整页变动次数和无关候选。节点替换、行身份变更、集合变化、
    // 新歧义和可见登录门禁仍会使证据失效。路径仅在内容脚本内比对。
    const signature = JSON.stringify([
      location.origin + location.pathname,
      result.decision,
      result.reasonCode,
      result.source,
      result.targets,
      result.conflicts,
      result.missingUnits,
      result.verification?.coveredUnits,
      report.items,
      nodes.map((el) => (el.matches('a[href]') ? publicDestination(el) : undefined)),
      popupIdentity(plan, nodes),
    ])
    return { nodes, report, signature }
  }

  function draw() {
    display.preview(
      active.flatMap(({ nodes }) => nodes),
      active.flatMap(({ group, nodes }) => (group ? [nodes] : [])),
      new Set(active.flatMap(({ plan, nodes }) => (plan.bundle.target.popup ? nodes : []))),
    )
  }

  function affectsPage(record: MutationRecord) {
    if (record.target === display.host) return false
    if (record.type !== 'childList') return true
    return [...record.removedNodes, ...record.addedNodes].some((node) => node !== display.host)
  }
  function stale() {
    clear()
    onStale(++revision)
  }
  function recheck() {
    timer = undefined
    let popupChanged = false
    for (const view of active) {
      const { plan, signature } = view
      if (requiresLogin(plan.bundle.scope)) {
        stale()
        return
      }
      const next = evaluate(plan)
      if (next.signature === signature) continue
      if (!plan.bundle.target.popup) {
        stale()
        return
      }
      // Keep the subscription so real visibility changes can wake the workbench.
      // Its next preview request checks the captured evidence before redrawing.
      view.signature = next.signature
      view.nodes = []
      popupChanged = true
    }
    if (popupChanged) {
      draw()
      onStale(++revision)
    }
  }
  function schedule() {
    // 使用固定窗口合并更新。即使广告、时间标签持续变化也不会无限延后检查。
    if (active.length && timer === undefined) timer = setTimeout(recheck, 80)
  }

  const monitor = new MutationObserver((records) => {
    if (!records.some(affectsPage)) return
    display.update()
    schedule()
  })
  const watch = (root: DomRoot) =>
    monitor.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
  watch(document)
  addEventListener('popstate', schedule)
  addEventListener('resize', () => {
    if (active.some(({ plan }) => plan.bundle.target.layoutGroup || plan.bundle.target.popup))
      schedule()
  })
  if ('navigation' in window && window.navigation instanceof EventTarget) {
    window.navigation.addEventListener('currententrychange', schedule)
  }

  function clear() {
    active = []
    for (const stop of popupSubscriptions) stop()
    popupSubscriptions = []
    clearTimeout(timer)
    timer = undefined
    display.preview([])
    monitor.disconnect()
    watch(document)
  }

  function previewGroup(fingerprints: FingerprintV1[]) {
    const evaluations = fingerprints.map((fp) => {
      const plan = compile(fp)
      return { plan, ...evaluate(plan) }
    })
    // 整组先求值再一起替换，避免不同目标相互改变证据版本，或只显示最后一项。
    // 节点刚发生替换，尚未投递 MutationObserver 时也要同步发现。
    if (
      active.length &&
      (active.length !== evaluations.length ||
        active.some((prev, index) => prev.signature !== evaluations[index].signature))
    )
      revision++
    clear()
    for (const { plan, signature, nodes, report } of evaluations) {
      const layout = plan.bundle.target.layoutGroup
      active.push({
        plan,
        signature,
        nodes,
        group: !!layout && report.decision === 'matched' && nodes.length === layoutSize(layout),
      })
      if (plan.bundle.target.popup) {
        let initialized = false
        popupSubscriptions.push(
          adapter.observe(plan, () => {
            if (initialized) {
              display.update()
              schedule()
            }
            initialized = true
          }),
        )
      }
      if (!plan.bundle.scope.roots.length) continue
      try {
        localRoot(plan.bundle.scope, watch)
      } catch {
        /* SDK 在预览结果中报告不可用根。 */
      }
    }
    draw()
    return { results: evaluations.map(({ report }) => ({ ...report, contextRevision: revision })) }
  }

  function preview(payload: Payload) {
    return previewGroup([payload.fingerprint!]).results[0]
  }
  return { preview, previewGroup, clear, revision: () => revision }
}
