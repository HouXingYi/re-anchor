import { compile, visible, type LocalRootAdapter, type Plan } from '@re-anchor/matcher'
import { isSensitive } from './controls'
import { requiresLogin } from './auth'
import { ACTION_TTL_MS, randomId, type Payload, type Step } from './wire'

const allowedKeys = new Set(['Tab', 'Enter', 'Escape', 'ArrowDown', 'ArrowUp', ' '])
export function risk(el: Element, action: Step['action']): Step['risk'] {
  const label = [
    el.getAttribute('aria-label'),
    el.textContent,
    el.getAttribute('data-action'),
  ].join(' ')
  if (
    el.matches('button[type=submit],input[type=submit],form button:not([type])') ||
    /保存|支付|删除|提交|退款|发送|转账|发货确认|确认发货|取消订单|购买|下单|save|delete|submit|pay\b|purchase|checkout|send\b/i.test(
      label,
    )
  )
    return 'possibleWrite'
  if (
    ['hover', 'scroll'].includes(action) ||
    /详情|查看|列表|展开|收起|订单|待发货|切换|更多|下一页|明细|包裹|店|^\s*\d+\s*$|details|view|more|next|open/i.test(
      label,
    )
  )
    return 'read'
  return 'unknown'
}
function setFormValue(target: HTMLElement, action: 'select' | 'fill', text: string) {
  if (action === 'select') {
    if (!(target instanceof HTMLSelectElement)) throw Error('UNSUPPORTED_CONTROL')
    const available = Array.from(target.options).some(
      (option) => option.value === text && !option.disabled,
    )
    if (!available) throw Error('OPTION_MISSING')
  } else {
    const textControl = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
    if (
      !textControl ||
      target.matches(
        ':read-only,[type=checkbox],[type=radio],[type=submit],[type=reset],[type=button]',
      )
    ) {
      throw Error('UNSUPPORTED_CONTROL')
    }
  }

  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set
  if (!setter) throw Error('UNSUPPORTED_CONTROL')
  setter.call(target, text)
  for (const type of ['input', 'change']) {
    target.dispatchEvent(new Event(type, { composed: true, bubbles: true }))
  }
}

function canPerform(target: Element) {
  return (
    !isSensitive(target) &&
    visible(target) &&
    !target.closest(':disabled,[inert],[aria-disabled=true]')
  )
}

function perform(target: Element, { action, value }: Payload) {
  if (!canPerform(target)) throw Error('ACTION_UNAVAILABLE')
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
        target.dispatchEvent(
          new EventClass(type, { bubbles: type !== 'mouseenter', composed: true }),
        )
      }
      break
    case 'key':
      if (!allowedKeys.has(text)) throw Error('UNSUPPORTED_KEY')
      target.focus()
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(
          new KeyboardEvent(type, { key: text, bubbles: true, composed: true, cancelable: true }),
        )
      }
      break
    case 'fill':
    case 'select':
      setFormValue(target, action, text)
      break
    case 'scroll': {
      if (!/^\d{1,8}$/.test(text)) throw Error('INVALID_VALUE')
      target.scrollTop = Number(text)
      break
    }
    default:
      throw Error('UNSUPPORTED_ACTION')
  }
  return { performed: true }
}

export function replayer(adapter: LocalRootAdapter) {
  const grants = new Map<string, { plan: Plan; target: Element; until: number }>()
  return {
    revoke() {
      grants.clear()
    },
    locate(payload: Payload) {
      if (!payload.locator || payload.locator.target.cardinality !== 'one')
        throw Error('SINGLE_TARGET_REQUIRED')
      const plan = compile(payload.locator)
      const result = adapter.query(plan, 'step')
      const count = result.targets.length
      const node =
        count === 1 && result.decision === 'matched' && adapter.resolve(result.targets[0])
      if (!node) return { ...result, count }
      if (!canPerform(node)) {
        return { ...result, count, decision: 'waiting', reasonCode: 'ACTION_UNAVAILABLE' }
      }
      const token = randomId()
      grants.set(token, { plan, target: node, until: performance.now() + ACTION_TTL_MS })
      setTimeout(() => grants.delete(token), ACTION_TTL_MS)
      return { ...result, token, count, risk: risk(node, 'click') }
    },
    perform(payload: Payload) {
      const token = payload.token ?? ''
      const grant = grants.get(token)
      grants.delete(token)
      if (!grant || grant.until < performance.now()) throw Error('STALE_ACTION')
      if (requiresLogin(grant.plan.bundle.scope)) throw Error('AUTH_EXPIRED')
      const result = adapter.query(grant.plan, 'step')
      if (
        result.decision !== 'matched' ||
        result.targets.length !== 1 ||
        adapter.resolve(result.targets[0]) !== grant.target
      )
        throw Error('STALE_ACTION')
      return perform(grant.target, payload)
    },
  }
}
