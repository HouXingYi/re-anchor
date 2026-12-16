import {
  compile,
  layoutSize,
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
import type { Payload } from './wire'

type Preview = {
  plan: Plan
  mode: 'css' | 'verify'
  signature: string
}

export function previewSession(
  adapter: LocalRootAdapter,
  display: ReturnType<typeof overlay>,
  onStale: (revision: number) => void,
) {
  let active: Preview[] = []
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function evaluate(plan: Plan, mode: Preview['mode']) {
    const result = adapter.query(plan, mode)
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
    ])
    return { nodes, report, signature }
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
    for (const { plan, mode, signature } of active) {
      if (requiresLogin(plan.bundle.scope) || evaluate(plan, mode).signature !== signature) {
        stale()
        return
      }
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
    if (active.some(({ plan }) => plan.bundle.target.layoutGroup)) schedule()
  })
  if ('navigation' in window && window.navigation instanceof EventTarget) {
    window.navigation.addEventListener('currententrychange', schedule)
  }

  function clear() {
    active = []
    clearTimeout(timer)
    timer = undefined
    display.preview([])
    monitor.disconnect()
    watch(document)
  }

  function previewGroup(fingerprints: FingerprintV1[], mode: Preview['mode'] = 'verify') {
    const evaluations = fingerprints.map((fp) => {
      const plan = compile(fp)
      return { plan, ...evaluate(plan, mode) }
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
    const groups: Element[][] = []
    for (const { plan, signature, nodes, report } of evaluations) {
      active.push({ plan, mode, signature })
      const group = plan.bundle.target.layoutGroup
      if (
        mode === 'verify' &&
        group &&
        report.decision === 'matched' &&
        nodes.length === layoutSize(group)
      )
        groups.push(nodes)
      if (!plan.bundle.scope.roots.length) continue
      try {
        localRoot(plan.bundle.scope, watch)
      } catch {
        /* SDK 在预览结果中报告不可用根。 */
      }
    }
    display.preview(
      evaluations.flatMap((entry) => entry.nodes),
      groups,
    )
    return { results: evaluations.map(({ report }) => ({ ...report, contextRevision: revision })) }
  }

  function preview(payload: Payload) {
    return previewGroup([payload.fingerprint!], payload.cssOnly ? 'css' : 'verify').results[0]
  }
  return { preview, previewGroup, clear, revision: () => revision }
}
