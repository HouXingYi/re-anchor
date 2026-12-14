import { computeAccessibleName, getRole } from 'dom-accessibility-api'
import { MatcherError } from './compiler.js'
import type { DomRoot, Feature, Plan } from './types.js'

export const normalized = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ')
export function accessibleName(element: Element) {
  // Avoid pseudo-element/style walks for simple, text-only controls.
  const aria = element.getAttribute('aria-label')
  if (!element.hasAttribute('aria-labelledby')) {
    if (aria?.trim()) return normalized(aria)
    if (
      !element.children.length &&
      element.matches('button, a, [role="button"], [role="option"]') &&
      element.textContent?.trim()
    ) {
      return normalized(element.textContent)
    }
  }
  return normalized(computeAccessibleName(element) || element.textContent || '')
}
export const roleOf = (el: Element) => getRole(el) ?? el.localName

export function visible(el: Element) {
  if (!el.isConnected || el.closest('[hidden],[aria-hidden="true"]')) return false
  const view = el.ownerDocument.defaultView
  if (!view) return true // detached document used by a static case
  const style = view.getComputedStyle(el)
  if (style.visibility === 'hidden' || style.display === 'none') return false
  return !!el.getClientRects().length || style.display === 'contents'
}

export function satisfies(el: Element, rule: Feature, boundary: Element | DomRoot): boolean {
  switch (rule.kind) {
    case 'role':
      return roleOf(el) === rule.equals
    case 'tag':
      return el.localName === rule.equals
    case 'text':
      return normalized(el.textContent || '') === normalized(rule.equals)
    case 'name':
      return accessibleName(el) === normalized(rule.equals)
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
    case 'visible':
      return visible(el) === rule.equals
    case 'self':
      return el.matches(rule.css)
    case 'not':
      return !satisfies(el, rule.condition, boundary)
    case 'all':
      return rule.conditions.every((c) => satisfies(el, c, boundary))
    case 'any':
      return rule.conditions.some((c) => satisfies(el, c, boundary))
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
