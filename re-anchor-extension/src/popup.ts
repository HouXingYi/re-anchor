import {
  isPopupPanel,
  isExcludedPopupSurface,
  matchesFeature,
  popupBounds,
  visible,
  type DomRoot,
  type FingerprintV1,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass } from './anchors'
import {
  customControl,
  interactive,
  isSensitive,
  pointerButton,
  popoverTrigger,
  safeText,
} from './controls'
import { publicDestination } from './links'
import { protectedControls } from './regions'

const popupName =
  /(?:^|[\s_-])(?:popover|popper|popup|dropdown|flyout|menu|hover-panel)(?:$|[\s_-])/i
const triggerSelector = 'button,a[href],[role=button],[role=link],[aria-haspopup],' + customControl
const relations = ['aria-controls', 'aria-owns', 'popovertarget']

export type PopupSelection = {
  panel: Element
  trigger: Element
  panelCss: string
  popup: NonNullable<FingerprintV1['target']['popup']>
}

function labels(el: Element) {
  return [el.id, el.getAttribute('class'), el.getAttribute('aria-label')].filter(Boolean).join(' ')
}

function near(panel: Element, trigger: Element) {
  const a = popupBounds(panel)
  const b = popupBounds(trigger)
  return (
    !!a &&
    !!b &&
    a.width >= 32 &&
    a.height >= 20 &&
    b.width > 0 &&
    b.height > 0 &&
    Math.max(b.left - a.right, a.left - b.right) <= 44 &&
    Math.max(b.top - a.bottom, a.top - b.bottom) <= 44
  )
}

function qualifiedPanel(panel: Element, blocked: (el: Element) => boolean) {
  if (
    !isPopupPanel(panel) ||
    blocked(panel) ||
    isSensitive(panel) ||
    panel.matches(interactive) ||
    panel.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[inert]') ||
    matchesFeature(panel, protectedControls, panel)
  )
    return false
  const controls = panel.querySelectorAll(interactive)
  // 滚动面板可以包含很多屏外条目。对整个面板保留敏感控件检查，
  // 已屏蔽项则在选中具体范围时排除，不连带否决其他独立控件。
  if (!controls.length || controls.length > 1024) return false
  let rendered = false
  for (const control of controls) {
    if (isSensitive(control)) return false
    rendered ||= visible(control)
  }
  return rendered
}

export function popupBlocked(target: Element, blocked: (el: Element) => boolean) {
  if (blocked(target)) return true
  for (const child of target.querySelectorAll('*')) {
    if (blocked(child)) return true
  }
  return false
}

function qualifiedTrigger(panel: Element, trigger: Element) {
  return (
    panel !== trigger &&
    !panel.contains(trigger) &&
    !trigger.contains(panel) &&
    visible(trigger) &&
    !isSensitive(trigger) &&
    !isExcludedPopupSurface(trigger) &&
    near(panel, trigger)
  )
}

function explicitTriggers(panel: Element) {
  if (!panel.id) return []
  const root = panel.getRootNode() as DomRoot
  const id = CSS.escape(panel.id)
  return Array.from(
    root.querySelectorAll(relations.map((key) => '[' + key + '~="' + id + '"]').join(',')),
  )
}

function relativeContainer(panel: Element, trigger: Element) {
  // 允许短的包装链，避免把整个页头当成触发控件与弹层之间的关联。
  for (let el = panel.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (el.matches('html,body,main,nav,header') || el.childElementCount > 12) return
    if (!el.contains(trigger)) continue
    const local = Array.from(el.querySelectorAll(triggerSelector)).filter(
      (item) =>
        item !== trigger &&
        !trigger.contains(item) &&
        !item.contains(trigger) &&
        !panel.contains(item) &&
        visible(item),
    )
    if (!local.length) return el
    return
  }
}

// 同一触发控件下，优先选择定位外壳或滚动窗口，避免把内部长列表当作整块。
function popupShape(panel: Element) {
  const style = getComputedStyle(panel)
  if (panel.matches('[popover]') || ['absolute', 'fixed'].includes(style.position)) return 3
  if (
    ['auto', 'scroll', 'overlay'].includes(style.overflowY) &&
    panel.scrollHeight > panel.clientHeight
  )
    return 2
  return panel.matches('[role=menu],[role=listbox]') || popupName.test(labels(panel)) ? 1 : 0
}

function localSelector(node: Element) {
  const cls = simpleClass(node)
  return CSS.escape(node.localName) + (cls ? '.' + CSS.escape(cls) : '')
}

function qualifiedCss(node: Element, css: string) {
  const hits = (node.getRootNode() as DomRoot).querySelectorAll(css)
  if (hits.length !== 1 || hits[0] !== node) throw Error('AMBIGUOUS_ROOT')
  return css
}

function explicitPopup(panel: Element, trigger: Element): PopupSelection {
  if (
    !/^[a-z][\w:-]{0,79}$/i.test(panel.id) ||
    /secret|private|token|password|credential|session|cookie/i.test(panel.id)
  )
    throw Error('AMBIGUOUS_ROOT')
  let panelCss: string
  let triggerCss: string
  try {
    panelCss = anchor(panel)
  } catch {
    // Declarative references often have a numeric suffix. A unique public ID is valid
    // for this relation, and replay rejects it if the DOM later issues a different ID.
    panelCss = qualifiedCss(panel, '#' + CSS.escape(panel.id))
  }
  try {
    triggerCss = anchor(trigger)
  } catch {
    const id = CSS.escape(panel.id)
    triggerCss = qualifiedCss(
      trigger,
      ':is(' + relations.map((key) => '[' + key + '~="' + id + '"]').join(',') + ')',
    )
  }
  return { panel, trigger, panelCss, popup: { triggerCss, relation: 'idref' } }
}

function relativeSelector(node: Element, scope: string) {
  try {
    return anchor(node)
  } catch {
    const path = node.matches('a[href]') ? (publicDestination(node) ?? '') : ''
    return qualifiedCss(node, scope + ' ' + localSelector(node) + path)
  }
}

function localPopup(panel: Element, trigger: Element, container: Element): PopupSelection {
  let containerCss: string
  try {
    containerCss = anchor(container)
  } catch {
    const selector = localSelector(container)
    containerCss = qualifiedCss(container, selector + ':has(' + anchor(trigger) + ')')
  }
  const triggerCss = relativeSelector(trigger, containerCss)
  const panelCss = relativeSelector(panel, containerCss)
  return { panel, trigger, panelCss, popup: { triggerCss, relation: 'container', containerCss } }
}

export function findPopup(
  leaf: Element,
  blocked: (el: Element) => boolean,
  recentTriggers: Element[] = [],
  strict = false,
) {
  let best: PopupSelection | undefined
  let rank = 0
  let rejected: string | undefined
  for (
    let panel: Element | null = leaf, depth = 0;
    panel && depth < 20 && !panel.matches('html,body,main');
    panel = panel.parentElement, depth++
  ) {
    if (best && panel.contains(best.trigger)) break
    const explicit = explicitTriggers(panel)
    const shape = popupShape(panel)
    const priority = explicit.length ? 4 : shape
    if (priority <= rank || panel.matches(interactive) || popoverTrigger(panel)) continue
    let trigger: Element | undefined
    let container: Element | undefined
    for (const source of explicit.length ? explicit : recentTriggers) {
      if (panel.contains(source) || source.contains(panel) || !near(panel, source)) continue
      if (!explicit.length) {
        container = relativeContainer(panel, source)
        if (!container) continue
      }
      trigger = source
      break
    }
    // 点击明确的悬浮外壳时若未能验证，不把它悄悄降级成普通导航区。
    const declared =
      panel.matches('[popover]') ||
      (shape === 3 &&
        (popupName.test(labels(panel)) || panel.matches('[role=menu],[role=listbox]'))) ||
      (!!explicit.length && !!shape)
    if (!trigger && !declared) continue
    if (trigger && !explicit.length && shape === 2 && !popupName.test(labels(panel))) {
      // 仅有滚动条的普通列表不足以证明这是弹层。
      if (!trigger.hasAttribute('aria-haspopup') && !panel.matches('[role=menu],[role=listbox]'))
        continue
    }
    if (declared || (shape === 3 && trigger)) {
      rank = priority
      best = undefined
      rejected =
        isExcludedPopupSurface(panel) || blocked(panel) ? 'OBSCURED_TARGET' : 'POPUP_UNVERIFIED'
    }
    if (
      !trigger ||
      explicit.length > 1 ||
      !qualifiedTrigger(panel, trigger) ||
      !qualifiedPanel(panel, blocked)
    )
      continue
    try {
      best = container ? localPopup(panel, trigger, container) : explicitPopup(panel, trigger)
      rank = priority
      if (explicit.length) return best
    } catch {
      continue
    }
  }
  if (!best && strict && rejected) throw Error(rejected)
  return best
}

export function triggerForPointer(node: Element) {
  const standard = node.closest(triggerSelector)
  if (standard) return standard
  for (let el: Element | null = node, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (pointerButton(el)) return el
    // 无 role 的小型悬停入口，仅认真实经过、与浮层独占同一局部包装的入口。
    const parent = el.parentElement
    if (!parent || parent.childElementCount !== 2 || parent.matches('html,body,main,nav,header'))
      continue
    const sibling = el.nextElementSibling || el.previousElementSibling
    if (!sibling || popupShape(sibling) !== 3 || el.querySelector(triggerSelector)) continue
    const box = popupBounds(el)
    if (box && box.width <= 560 && box.height <= 120 && near(sibling, el)) return el
  }
  return null
}

export function popupForTrigger(trigger: Element, blocked: (el: Element) => boolean) {
  const root = trigger.getRootNode() as DomRoot
  const panels = new Map<Element, PopupSelection>()
  function check(node: Element) {
    if (!visible(node)) return
    const popup = findPopup(node, blocked, [trigger])
    if (popup?.trigger === trigger) panels.set(popup.panel, popup)
  }
  let declared = false
  for (const key of relations) {
    for (const id of (trigger.getAttribute(key) || '').trim().split(/\s+/).slice(0, 6)) {
      if (!id) continue
      declared = true
      const node = root.getElementById(id)
      if (node) check(node)
    }
  }
  if (declared) return panels.size === 1 ? panels.values().next().value : undefined
  // 和 relativeContainer 的三层范围一致，只遍历触发控件之外的分支。
  let budget = 96
  function scan(node: Element, depth: number) {
    if (--budget < 0 || node.contains(trigger)) return
    if (popupShape(node)) check(node)
    if (depth > 1 && !panels.has(node)) {
      for (const child of node.children) {
        if (budget < 0) break
        scan(child, depth - 1)
      }
    }
  }
  for (let el = trigger.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (el.matches('html,body,main,nav,header') || el.childElementCount > 12) break
    for (const child of el.children) scan(child, 3)
    if (panels.size > 1 || budget < 0) return
    if (panels.size) return panels.values().next().value
  }
}

export function declaredPanels(root: DomRoot) {
  const panels = new Set<Element>()
  for (const trigger of Array.from(
    root.querySelectorAll('[aria-controls],[aria-owns],[popovertarget]'),
  ).slice(0, 128)) {
    if (!visible(trigger)) continue
    for (const key of relations) {
      for (const id of (trigger.getAttribute(key) || '').trim().split(/\s+/).slice(0, 6)) {
        const panel = id && root.getElementById(id)
        if (panel && visible(panel)) panels.add(panel)
        if (panels.size >= 24) return panels
      }
    }
  }
  return panels
}

export function popupLabel({ trigger }: PopupSelection) {
  const label = safeText(trigger.getAttribute('aria-label') || trigger.textContent || '')
  return label ? '「' + label + '」的悬浮面板' : '悬浮面板'
}

export function popupFingerprint(selection: PopupSelection, target: Element): FingerprintV1 {
  const { panel, popup, panelCss } = selection
  const css = target === panel ? panelCss : relativeSelector(target, panelCss)
  return {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    mode: 'specific',
    intent:
      target === panel ? popupLabel(selection) : safeText(target.textContent || '') || '面板内控件',
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(panel) },
    region: { css: panelCss, cardinality: 'one' },
    target: {
      cardinality: 'one',
      css: [css],
      popup,
      must: [{ kind: 'visible', equals: true }],
      exclude: [],
      signals: [],
    },
    verify: { ready: 'regionVisible', empty: 'reject', coverage: 'target' },
  }
}
