import { visible, type DomRoot, type MatchResult } from '@re-anchor/matcher'
import type { Appearance } from '../../contracts/policy'
import { anchor, localRoot } from './anchors'
import { randomId, type Guard } from './wire'

export function suggestAppearance(target: Element): Appearance {
  const parent = target.parentElement?.closest(
    'dialog,[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tabpanel],[popover],details',
  )
  if (parent) {
    try {
      return { kind: 'region', css: anchor(parent), reason: '仅在该弹窗、菜单或面板展开时统计。' }
    } catch {
      return { kind: 'none', reason: '无法区分多个相似的上级区域。' }
    }
  }
  if (target.closest('tr,article,li,[role=row],[role=listitem]'))
    return { kind: 'none', reason: '列表中可能暂时没有这项内容。' }
  return { kind: 'page', reason: '按页面加载后的访问次数统计。' }
}

export type Sample = {
  guard: Guard
  result?: MatchResult
  hit: boolean
  covered: boolean
}

type Opportunity = {
  element?: Element
  id: string
  start: number
  sent?: boolean
}
const settleMs = 2200

// 仅查看已完成的本地匹配结果。出现条件永远不能决定是否执行屏蔽。
export function opportunityTracker(report: (type: string, payload: unknown) => void) {
  const current = new Map<string, Opportunity>()
  let inputs: Sample[] = []
  let visit = ''
  let pending: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const observer = new MutationObserver(schedule)
  const watched = new Set<DomRoot>()
  function observe(root: DomRoot) {
    if (watched.has(root)) return
    watched.add(root)
    observer.observe(root, { subtree: true, childList: true, attributes: true })
  }
  function schedule() {
    if (!inputs.length || pending !== undefined) return
    pending = setTimeout(check, 40)
  }
  function put(sample: Sample, opp: Opportunity, hit: boolean) {
    if (opp.sent === true || opp.sent === hit) return
    const { id: targetId, revision } = sample.guard
    opp.sent = hit
    report('policy.observation', { targetId, revision, opportunityId: opp.id, hit })
  }
  function check() {
    pending = undefined
    clearTimeout(retry)
    observer.disconnect()
    watched.clear()
    if (!inputs.length || document.readyState === 'loading') return
    const now = performance.now()
    let next = Infinity
    for (const sample of inputs) {
      const { guard, result, covered, hit } = sample
      const { appearance, id } = guard
      if (!result || appearance.kind === 'none') continue
      let element: Element | undefined
      if (appearance.kind === 'region') {
        observe(document)
        try {
          const root = localRoot(guard.fingerprint.scope, observe)
          const matches = root.querySelectorAll(appearance.css!)
          if (matches.length === 1 && visible(matches[0])) element = matches[0]
        } catch {
          // 无法确认上级区域时跳过统计，避免把未打开的弹窗计为失效。
        }
        if (!element) {
          current.delete(id)
          continue
        }
      }
      if (
        covered ||
        result.decision === 'empty' ||
        result.decision === 'unavailable' ||
        ['NOT_READY', 'OUTSIDE_SCOPE', 'REGION_HIDDEN', 'COVERAGE_UNPROVEN'].includes(
          result.reasonCode ?? '',
        )
      )
        continue
      let opp = current.get(id)
      if (!opp || element !== opp.element) {
        opp = { id: element ? randomId() : visit, start: now, element }
        current.set(id, opp)
      }
      if (hit) put(sample, opp, true)
      else if (opp.sent === undefined && document.readyState === 'complete') {
        const remaining = opp.start + settleMs - now
        if (remaining <= 0) put(sample, opp, false)
        else next = Math.min(next, remaining)
      }
    }
    if (Number.isFinite(next)) retry = setTimeout(schedule, next)
  }
  for (const event of [
    'DOMContentLoaded',
    'load',
    'resize',
    'transitionend',
    'animationend',
    'toggle',
  ])
    addEventListener(event, schedule, true)
  return (samples: Sample[], currentVisit: string) => {
    if (visit !== currentVisit) current.clear()
    visit = currentVisit
    const next = samples.filter((s) => s.guard.appearance.kind !== 'none')
    const retained = new Set(next.map((s) => s.guard))
    for (const prev of inputs) if (!retained.has(prev.guard)) current.delete(prev.guard.id)
    inputs = next
    if (!inputs.length) {
      observer.disconnect()
      watched.clear()
      clearTimeout(retry)
      return
    }
    schedule()
  }
}
