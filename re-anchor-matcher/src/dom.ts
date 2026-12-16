import { computeAccessibleName, getRole } from 'dom-accessibility-api'
import { MatcherError } from './compiler.js'
import type { DomRoot, Feature, Plan } from './types.js'

export const normalized = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ')

type LabelLookup = (control: Element) => boolean

function simpleTextControl(element: Element, hasLabel?: LabelLookup) {
  if (element.children.length || element.hasAttribute('aria-owns')) return false
  // 原生标签既能通过 for 关联，也能包裹控件。只有能排除这两种情况时才可
  // 快速读取字面文本，避免在长列表中逐个按钮遍历文档计算关联标签。
  if ('labels' in element) {
    if (element.closest('label')) return false
    if (element.id && (!hasLabel || hasLabel(element))) return false
  }
  return element.matches('button, a, [role="button"], [role="option"]')
}

function nameOf(element: Element, hasLabel?: LabelLookup) {
  const aria = element.getAttribute('aria-label')
  if (!element.hasAttribute('aria-labelledby')) {
    if (aria?.trim()) return normalized(aria)
    if (simpleTextControl(element, hasLabel) && element.textContent?.trim())
      return normalized(element.textContent)
  }
  return normalized(computeAccessibleName(element) || element.textContent || '')
}
export function accessibleName(element: Element) {
  return nameOf(element)
}
export const roleOf = (el: Element) => getRole(el) ?? el.localName

// 空列表的容器可以已参与布局但高度为零。是否就绪要结合加载标记和空状态判断，
// 用户可操作的具体目标则必须具有可见尺寸。
export function rendered(el: Element, requireSize = false) {
  if (!el.isConnected || el.closest('[hidden],[aria-hidden="true"]')) return false
  const view = el.ownerDocument.defaultView
  if (!view) return true // detached document used by a static case
  const style = view.getComputedStyle(el)
  if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0')
    return false
  if (style.display === 'contents') return true
  if (
    typeof el.checkVisibility === 'function' &&
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return false
  const rects = el.getClientRects()
  return requireSize
    ? Array.from(rects).some((rect) => rect.width > 0 && rect.height > 0)
    : !!rects.length
}

export function visible(el: Element) {
  return rendered(el, true)
}

// 候选来自同一文档或 Shadow Root，标签可能位于业务区域之外。只在本轮
// 查询遇到带 id 的简单控件时建立索引，绝不跨 DOM 变更或同步事件复用。
export function createCandidateMatcher() {
  let labelTargets: Set<string> | undefined
  function hasLabel(control: Element) {
    if (!labelTargets) {
      const root = control.getRootNode() as DomRoot
      const labels = root.querySelectorAll<HTMLLabelElement>('label[for]')
      labelTargets = new Set(Array.from(labels, (label) => label.htmlFor))
    }
    return labelTargets.has(control.id)
  }
  return (el: Element, rule: Feature, boundary: Element | DomRoot) =>
    testFeature(el, rule, boundary, hasLabel)
}

export function satisfies(el: Element, rule: Feature, boundary: Element | DomRoot) {
  return testFeature(el, rule, boundary)
}

function testFeature(
  el: Element,
  rule: Feature,
  boundary: Element | DomRoot,
  hasLabel?: LabelLookup,
): boolean {
  switch (rule.kind) {
    case 'role':
      return roleOf(el) === rule.equals
    case 'tag':
      return el.localName === rule.equals
    case 'text':
      return normalized(el.textContent || '') === normalized(rule.equals)
    case 'name':
      return nameOf(el, hasLabel) === normalized(rule.equals)
    case 'attribute':
      return el.getAttribute(rule.name) === rule.equals
    case 'ancestor': {
      const ancestor = el.parentElement?.closest(rule.css)
      return !!ancestor && boundary.contains(ancestor)
    }
    case 'adjacent':
      return [el.nextElementSibling, el.previousElementSibling].some(
        (s) => s?.matches(rule.css) && boundary.contains(s),
      )
    case 'descendant':
      return !!el.querySelector(rule.css)
    case 'layoutDescendant':
      // 只排除没有布局框的后代。透明或 aria-hidden 的控件仍可能响应用户输入。
      for (const child of el.querySelectorAll(rule.css)) {
        if (
          child.ownerDocument.defaultView
            ? child.getClientRects().length > 0
            : !child.closest('[hidden]')
        )
          return true
      }
      return false
    case 'visible':
      return visible(el) === rule.equals
    case 'self':
      return el.matches(rule.css)
    case 'not':
      return !testFeature(el, rule.condition, boundary, hasLabel)
    case 'all':
      return rule.conditions.every((c) => testFeature(el, c, boundary, hasLabel))
    case 'any':
      return rule.conditions.some((c) => testFeature(el, c, boundary, hasLabel))
  }
}

const checked = new WeakMap<Document, WeakSet<Plan>>()
export function validateCSS(plan: Plan, doc: Document) {
  let cache = checked.get(doc)
  if (cache?.has(plan)) return
  const scratch = doc.createElement('div')
  try {
    for (const selector of plan.selectors) scratch.matches(selector)
  } catch (error) {
    throw new MatcherError('INVALID_SELECTOR', String(error))
  }
  if (!cache) checked.set(doc, (cache = new WeakSet()))
  cache.add(plan)
}

export function walkRoots(plan: Plan, base: DomRoot) {
  const doc = base.ownerDocument ?? (base as Document)
  validateCSS(plan, doc)
  const { scope } = plan.bundle
  const url = doc.location
  const roots = [base]
  if (url && (scope.origin !== url.origin || !url.pathname.startsWith(scope.pathPrefix))) {
    return { roots, error: 'OUTSIDE_SCOPE' }
  }
  let root = base
  for (const [index, hop] of scope.roots.entries()) {
    const hosts = root.querySelectorAll(hop.host.css)
    if (hosts.length !== 1)
      return { roots, error: hosts.length ? 'AMBIGUOUS_ROOT' : 'ROOT_UNAVAILABLE', index }
    const host = hosts[0]
    const child =
      hop.kind === 'openShadow' ? host.shadowRoot : (host as HTMLIFrameElement).contentDocument
    if (!child) return { roots, error: 'ROOT_UNAVAILABLE', index }
    if (hop.kind === 'frame') {
      const target = (child as Document).location
      if (
        !target ||
        target.origin !== hop.origin ||
        (hop.pathHint && !target.pathname.startsWith(hop.pathHint))
      ) {
        return { roots, error: 'ROOT_UNAVAILABLE', index }
      }
    }
    roots.push(child)
    root = child
  }
  return { roots, root }
}
