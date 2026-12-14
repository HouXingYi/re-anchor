import type { LocalRootAdapter } from '@re-anchor/matcher'
import { risk } from './actions'
import { anticipate } from './assertions'
import { generate } from './locator'
import { clickable, isSensitive, safeText } from './controls'
import { enrich } from './strategies'
import { randomId, type Scope, type Step } from './wire'

type Send = (type: string, payload: unknown) => void

function capture(el: Element, scope: Scope, adapter?: LocalRootAdapter) {
  const result = generate(el)
  if (adapter) {
    result.candidates = enrich(result.candidates, el, adapter)
    if (!result.candidates.length) throw Error('AMBIGUOUS_TARGET')
    result.fingerprint = result.candidates[0].fingerprint
    result.intent = result.fingerprint.intent
  }
  for (const { fingerprint } of result.candidates) {
    if (scope.roots.length)
      fingerprint.scope = { ...scope, roots: [...scope.roots, ...fingerprint.scope.roots] }
  }
  return result
}

export function recorder(
  send: Send,
  scope: () => Scope | undefined,
  hover: (el?: Element) => void,
  adapter: LocalRootAdapter,
) {
  let recording = false,
    picking = false
  let pending: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    if (timer) clearTimeout(timer)
    const previous = pending
    pending = undefined
    previous?.()
  }
  function fail(error: unknown) {
    send('capture.error', { reason: error instanceof Error ? error.message : 'CAPTURE_FAILED' })
  }
  function record(el: Element, action: Step['action'], value?: string) {
    const binding = scope()
    if (!binding) return fail(Error('ROOT_UNAVAILABLE'))
    if (isSensitive(el)) return fail(Error('SENSITIVE_CONTROL'))
    if (value !== undefined && (value.length > 120 || safeText(value) !== value))
      return fail(Error('SENSITIVE_VALUE'))
    flush()
    const { fingerprint, intent } = capture(el, binding)
    const step: Step = {
      id: randomId(),
      action,
      intent,
      locator: fingerprint,
      value,
      after: [],
      risk: risk(el, action),
    }
    const after = anticipate(el, step)
    pending = () => {
      try {
        step.after = after()
      } catch {
        step.after = [{ kind: 'loaded' }]
      }
      send('capture.step', step)
    }
    // 用户事件的微任务可能先于页面处理函数触发。等待下一任务或下一动作，再断言页面变化。
    timer = setTimeout(flush, 35)
  }

  addEventListener('pagehide', flush, true)
  addEventListener(
    'pointermove',
    (event) => {
      if (picking) {
        const el = event.composedPath().find((node) => node instanceof Element)
        if (el) hover(clickable(el))
      }
    },
    true,
  )
  addEventListener(
    'change',
    (event) => {
      if (!recording || picking || !event.isTrusted) return
      const el = event.composedPath()[0]
      try {
        if (el instanceof HTMLSelectElement) record(el, 'select', el.value)
        else if (
          (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
          !el.matches('[type=checkbox],[type=radio],[type=file]')
        )
          record(el, 'fill', el.value)
      } catch (err) {
        fail(err)
      }
    },
    true,
  )
  addEventListener(
    'mouseover',
    (event) => {
      if (!recording || picking || !event.isTrusted) return
      const el = event.composedPath()[0]
      const menu = el instanceof Element && el.closest('[aria-haspopup=true],[aria-haspopup=menu]')
      if (!menu || (event.relatedTarget instanceof Node && menu.contains(event.relatedTarget)))
        return
      try {
        record(menu, 'hover')
      } catch (err) {
        fail(err)
      }
    },
    true,
  )
  let scrollTimer: ReturnType<typeof setTimeout> | undefined
  addEventListener(
    'scroll',
    (event) => {
      if (!recording || picking || !event.isTrusted) return
      const el = event.target === document ? document.scrollingElement : event.target
      if (!(el instanceof HTMLElement)) return
      clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => {
        if (!recording || picking) return
        try {
          record(el, 'scroll', String(Math.max(0, Math.round(el.scrollTop))))
        } catch (err) {
          fail(err)
        }
      }, 250)
    },
    true,
  )

  function endPicking() {
    picking = false
    hover()
  }

  function handlePick(event: Event, el: Element) {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.isTrusted) return
    if (event instanceof KeyboardEvent && event.key === 'Escape') {
      endPicking()
      send('capture.cancelled', {})
      return
    }
    const activateByKey =
      event instanceof KeyboardEvent &&
      event.type === 'keydown' &&
      ['Enter', ' '].includes(event.key)
    if (event.type !== 'click' && !activateByKey) return
    const binding = scope()
    if (!binding) return fail(Error('ROOT_UNAVAILABLE'))
    try {
      const result = capture(el, binding, adapter)
      endPicking()
      send('capture.picked', result)
    } catch (error) {
      fail(error)
    }
  }

  function handle(event: Event, child: Element) {
    const el = clickable(child)
    if (picking) return handlePick(event, el)
    if (!recording || !event.isTrusted) return
    try {
      if (
        event.type === 'click' &&
        !el.matches(
          'textarea,select,input:not([type=checkbox],[type=radio],[type=submit],[type=button])',
        )
      ) {
        record(el, 'click')
      } else if (
        event instanceof KeyboardEvent &&
        event.type === 'keydown' &&
        !event.repeat &&
        ['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(event.key) &&
        !el.matches('a,button,select')
      ) {
        record(el, 'key', event.key)
      }
    } catch (error) {
      fail(error)
    }
  }

  return {
    start() {
      recording = true
    },
    stop() {
      flush()
      recording = false
      endPicking()
    },
    pick() {
      flush()
      picking = true
    },
    cancel: endPicking,
    handle,
    picking: () => picking,
  }
}
