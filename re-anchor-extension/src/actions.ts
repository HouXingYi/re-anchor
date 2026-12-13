import { compile, visible, type DomRoot, type LocalRootAdapter, type Plan } from '@re-anchor/matcher'
import { anchor, isSensitive } from './locator'
import { requiresLogin } from './auth'
import { randomId, type Assertion, type Payload, type Scope, type Step } from './wire'

/** A worker-routed command is already in its destination frame. */
export function localRoot(scope?: Scope, onRoot?: (root: DomRoot) => void) {
  let root: DomRoot = document
  if (scope && (location.origin !== scope.origin || !location.pathname.startsWith(scope.pathPrefix))) throw Error('OUTSIDE_SCOPE')
  for (const hop of scope?.roots ?? []) {
    const hosts: NodeListOf<Element> = root.querySelectorAll(hop.host.css)
    if (hop.kind !== 'openShadow' || hosts.length !== 1 || !hosts[0].shadowRoot) throw Error('ROOT_UNAVAILABLE')
    root = hosts[0].shadowRoot
    onRoot?.(root)
  }
  return root
}

const active = (el: Element) => el.matches('.active,.selected,[aria-current="page"],[aria-pressed="true"]')
export function check(assertion: Assertion) {
  const root = localRoot(assertion.scope)
  const { kind, value, css } = assertion
  if (kind === 'loaded') return { passed: document.readyState !== 'loading' }
  if (kind === 'url') return { passed: !!value && (location.origin + location.pathname).startsWith(value) }
  if (!css) throw Error('INVALID_ASSERTION')
  const hits = root.querySelectorAll(css)
  if (kind === 'absent') return { passed: !hits.length }
  if (hits.length !== 1) return { passed: false, reason: hits.length ? 'AMBIGUOUS' : 'TARGET_MISSING' }
  const el = hits[0]
  switch (kind) {
    case 'visible': return { passed: visible(el) }
    case 'active': return { passed: active(el) }
    case 'checked': return { passed: (el.matches(':checked,[aria-checked="true"]')) === (value !== 'false') }
    case 'selected': return { passed: el.getAttribute('aria-selected') === (value ?? 'true') }
    case 'expanded': return { passed: el.getAttribute('aria-expanded') === (value ?? 'true') }
    case 'value': return { passed: !isSensitive(el) && value !== undefined && (el as HTMLInputElement).value === value }
    default: throw Error('INVALID_ASSERTION')
  }
}

// Read pre-action state synchronously. Compare selectors after dispatch because
// many UIs replace even the clicked element in their event listener.
export function anticipate(el: Element, step: Step) {
  const root = el.getRootNode() as DomRoot
  const scope = step.locator.scope
  const css = step.locator.target.css[0]
  const url = location.origin + location.pathname
  const previous = { active: active(el), expanded: el.getAttribute('aria-expanded'), selected: el.getAttribute('aria-selected') }
  const landmarks = 'dialog,aside,[role=dialog],[role=menu],[role=listbox],section,[data-action],[data-act],[aria-expanded=true],button'
  const describe = (item: Element) => [item.localName, item.id, item.getAttribute('role'),
    ...Array.from(item.attributes).filter(a => a.name.startsWith('data-')).map(a => a.name + '=' + a.value)].join('/')
  const seen = new Set(Array.from(root.querySelectorAll(landmarks), describe))
  return (): Assertion[] => {
    if (location.origin + location.pathname !== url) return [{ kind: 'url', value: location.origin + location.pathname }]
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
      if (step.action === 'fill' || step.action === 'select') return [{ kind: 'value', css, scope, value: step.value }]
    }
    for (const candidate of root.querySelectorAll(landmarks)) {
      if (seen.has(describe(candidate)) || !visible(candidate) || isSensitive(candidate)) continue
      try { return [{ kind: 'visible', css: anchor(candidate), scope }] } catch { /* not a unique landmark */ }
    }
    return [{ kind: 'loaded', scope }]
  }
}

const allowedKeys = new Set(['Tab', 'Enter', 'Escape', 'ArrowDown', 'ArrowUp', ' '])
export function risk(el: Element, action: Step['action']): Step['risk'] {
  const label = [el.getAttribute('aria-label'), el.textContent, el.getAttribute('data-action')].join(' ')
  if (el.matches('button[type=submit],input[type=submit],form button:not([type])') ||
    /保存|支付|删除|提交|退款|发送|转账|发货确认|确认发货|取消订单|购买|下单|save|delete|submit|pay\b|purchase|checkout|send\b/i.test(label)) return 'possibleWrite'
  if (['hover', 'scroll'].includes(action) || /详情|查看|列表|展开|收起|订单|待发货|切换|更多|下一页|明细|包裹|店|^\s*\d+\s*$|details|view|more|next|open/i.test(label)) return 'read'
  return 'unknown'
}
function perform(target: Element, { action, value }: Payload) {
  if (isSensitive(target) || !visible(target) || target.closest(':disabled,[inert],[aria-disabled=true]')) throw Error('ACTION_UNAVAILABLE')
  if (!(target instanceof HTMLElement)) throw Error('UNSUPPORTED_CONTROL')
  const text = value ?? ''
  if (typeof text !== 'string' || text.length > 4096) throw Error('INVALID_VALUE')
  switch (action) {
    case 'click':
      target.click()
      break
    case 'hover':
      for (const type of ['pointerover', 'mouseover', 'mouseenter', 'mousemove']) {
        const EventClass = type.startsWith('pointer') ? PointerEvent : MouseEvent
        target.dispatchEvent(new EventClass(type, { bubbles: type !== 'mouseenter', composed: true }))
      }
      break
    case 'key':
      if (!allowedKeys.has(text)) throw Error('UNSUPPORTED_KEY')
      target.focus()
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(new KeyboardEvent(type, { key: text, bubbles: true, composed: true, cancelable: true }))
      }
      break
    case 'fill': case 'select': {
      if (action === 'select' ? !(target instanceof HTMLSelectElement) :
        !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) ||
        target.matches(':read-only,[type=checkbox],[type=radio],[type=submit],[type=reset],[type=button]')) throw Error('UNSUPPORTED_CONTROL')
      if (target instanceof HTMLSelectElement && !Array.from(target.options).some(o => o.value === text && !o.disabled)) throw Error('OPTION_MISSING')
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set
      if (!setter) throw Error('UNSUPPORTED_CONTROL')
      setter.call(target, text)
      for (const type of ['input', 'change']) target.dispatchEvent(new Event(type, { composed: true, bubbles: true }))
      break
    }
    case 'scroll': {
      if (!/^\d{1,8}$/.test(text)) throw Error('INVALID_VALUE')
      target.scrollTop = Number(text)
      break
    }
    default: throw Error('UNSUPPORTED_ACTION')
  }
  return { performed: true }
}

export function replayer(adapter: LocalRootAdapter) {
  const grants = new Map<string, { plan: Plan, target: Element, until: number }>()
  return {
    revoke() { grants.clear() },
    locate(payload: Payload) {
      if (!payload.locator || payload.locator.target.cardinality !== 'one') throw Error('SINGLE_TARGET_REQUIRED')
      const plan = compile(payload.locator)
      const result = adapter.query(plan, 'step')
      const count = result.targets.length
      const node = count === 1 && result.decision === 'matched' && adapter.resolve(result.targets[0])
      if (!node) return { ...result, count }
      if (!visible(node) || node.closest(':disabled,[inert],[aria-disabled=true]') || isSensitive(node)) {
        return { ...result, count, decision: 'waiting', reasonCode: 'ACTION_UNAVAILABLE' }
      }
      const token = randomId()
      grants.set(token, { plan, target: node, until: performance.now() + 15_000 })
      setTimeout(() => grants.delete(token), 15000)
      return { ...result, token, count, risk: risk(node, 'click') }
    },
    perform(payload: Payload) {
      const token = payload.token ?? ''
      const grant = grants.get(token)
      grants.delete(token)
      if (!grant || grant.until < performance.now()) throw Error('STALE_ACTION')
      if (requiresLogin(grant.plan.bundle.scope)) throw Error('AUTH_EXPIRED')
      const result = adapter.query(grant.plan, 'step')
      if (result.decision !== 'matched' || result.targets.length !== 1 ||
          adapter.resolve(result.targets[0]) !== grant.target) throw Error('STALE_ACTION')
      return perform(grant.target, payload)
    }
  }
}
