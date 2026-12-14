import { visible, type DomRoot } from '@re-anchor/matcher'
import { anchor, localRoot } from './anchors'
import { isSensitive } from './controls'
import type { Assertion, Step } from './wire'

const active = (el: Element) =>
  el.matches('.active,.selected,[aria-current="page"],[aria-pressed="true"]')
export function check(assertion: Assertion) {
  const root = localRoot(assertion.scope)
  const { kind, value, css } = assertion
  if (kind === 'loaded') return { passed: document.readyState !== 'loading' }
  if (kind === 'url')
    return { passed: !!value && (location.origin + location.pathname).startsWith(value) }
  if (!css) throw Error('INVALID_ASSERTION')
  const hits = root.querySelectorAll(css)
  if (kind === 'absent') return { passed: !hits.length }
  if (hits.length !== 1)
    return { passed: false, reason: hits.length ? 'AMBIGUOUS' : 'TARGET_MISSING' }
  const el = hits[0]
  switch (kind) {
    case 'visible':
      return { passed: visible(el) }
    case 'active':
      return { passed: active(el) }
    case 'checked':
      return { passed: el.matches(':checked,[aria-checked="true"]') === (value !== 'false') }
    case 'selected':
      return { passed: el.getAttribute('aria-selected') === (value ?? 'true') }
    case 'expanded':
      return { passed: el.getAttribute('aria-expanded') === (value ?? 'true') }
    case 'value':
      return {
        passed: !isSensitive(el) && value !== undefined && (el as HTMLInputElement).value === value,
      }
    default:
      throw Error('INVALID_ASSERTION')
  }
}

// 页面可能在点击处理函数中同步替换整个组件，操作后需按选择器重新读取控件。
export function anticipate(el: Element, step: Step) {
  const root = el.getRootNode() as DomRoot
  const scope = step.locator.scope
  const css = step.locator.target.css[0]
  const url = location.origin + location.pathname
  const previous = {
    active: active(el),
    expanded: el.getAttribute('aria-expanded'),
    selected: el.getAttribute('aria-selected'),
  }
  const landmarks =
    'dialog,aside,[role=dialog],[role=menu],[role=listbox],section,[data-action],[data-act],[aria-expanded=true],button'
  const describe = (item: Element) =>
    [
      item.localName,
      item.id,
      item.getAttribute('role'),
      ...Array.from(item.attributes)
        .filter((a) => a.name.startsWith('data-'))
        .map((a) => a.name + '=' + a.value),
    ].join('/')
  const seen = new Set(Array.from(root.querySelectorAll(landmarks), describe))
  return (): Assertion[] => {
    if (location.origin + location.pathname !== url)
      return [{ kind: 'url', value: location.origin + location.pathname }]
    const targets = root.querySelectorAll(css)
    if (targets.length === 1) {
      const current = targets[0]
      if (active(current) && !previous.active) return [{ kind: 'active', css, scope }]
      for (const kind of ['expanded', 'selected'] as const) {
        const value = current.getAttribute('aria-' + kind)
        if (value && previous[kind] !== value) return [{ kind, css, scope, value }]
      }
      if (current.matches('input[type=checkbox],input[type=radio]')) {
        return [{ kind: 'checked', css, scope, value: String(current.matches(':checked')) }]
      }
      if (step.action === 'fill' || step.action === 'select')
        return [{ kind: 'value', css, scope, value: step.value }]
    }
    for (const candidate of root.querySelectorAll(landmarks)) {
      if (seen.has(describe(candidate)) || !visible(candidate) || isSensitive(candidate)) continue
      try {
        return [{ kind: 'visible', css: anchor(candidate), scope }]
      } catch {
        /* not a unique landmark */
      }
    }
    return [{ kind: 'loaded', scope }]
  }
}
