import { visible } from './dom.js'
import type { DomRoot, PopupAnchor } from './types.js'

type PopupLocation = {
  trigger?: Element
  panel?: Element
  container?: Element
  reason?: 'POPUP_CLOSED' | 'POPUP_ANCHOR_CHANGED' | 'POPUP_AMBIGUOUS'
}

/** Resolve the recorded relationship even when the site has not mounted the panel. */
export function locatePopup(root: DomRoot, anchor: PopupAnchor, panelCss: string): PopupLocation {
  const triggers = root.querySelectorAll(anchor.triggerCss)
  if (triggers.length !== 1)
    return { reason: triggers.length ? 'POPUP_AMBIGUOUS' : 'POPUP_ANCHOR_CHANGED' }
  const trigger = triggers[0]
  let container: Element | undefined
  if (anchor.relation === 'container') {
    const containers = root.querySelectorAll(anchor.containerCss)
    if (containers.length !== 1)
      return { trigger, reason: containers.length ? 'POPUP_AMBIGUOUS' : 'POPUP_ANCHOR_CHANGED' }
    container = containers[0]
    if (
      container === trigger ||
      container.matches('html,body,main,nav,header') ||
      !container.contains(trigger)
    )
      return { trigger, reason: 'POPUP_ANCHOR_CHANGED' }
  }

  const panels = root.querySelectorAll(panelCss)
  if (panels.length !== 1)
    return { trigger, container, reason: panels.length ? 'POPUP_AMBIGUOUS' : 'POPUP_CLOSED' }
  const panel = panels[0]
  const related = container
    ? container !== panel && container.contains(panel)
    : panel.id &&
      root.querySelectorAll('#' + CSS.escape(panel.id)).length === 1 &&
      ['aria-controls', 'aria-owns', 'popovertarget'].some((name) =>
        trigger.getAttribute(name)?.trim().split(/\s+/).includes(panel.id),
      )
  if (!related || panel.contains(trigger) || trigger.contains(panel))
    return { trigger, container, reason: 'POPUP_ANCHOR_CHANGED' }
  return { trigger, panel, container }
}

const protectedInput =
  'input[type=password],input[type=file],[autocomplete*=password i],' +
  '[autocomplete=one-time-code i],[autocomplete^="cc-" i]'
const modal = 'dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[inert]'
const protectedName =
  /(?:^|[\s_-])(?:modal|mask|overlay|backdrop|login|log-in|signin|sign-in|qrcode|qr-code|auth|captcha|payment)(?:$|[\s_-])/i

export function isExcludedPopupSurface(element: Element): boolean {
  const labels = [element.id, element.getAttribute('class'), element.getAttribute('aria-label')]
    .filter(Boolean)
    .join(' ')
  return protectedName.test(labels)
}

const clipsOverflow = new Set(['auto', 'hidden', 'clip', 'scroll', 'overlay'])

/** Intersect the surface with its scrollports and the document viewport. */
export function popupBounds(element: Element) {
  const view = element.ownerDocument.defaultView
  if (!view) return
  const bounds = element.getBoundingClientRect()
  let left = Math.max(0, bounds.left)
  let top = Math.max(0, bounds.top)
  let right = Math.min(view.innerWidth, bounds.right)
  let bottom = Math.min(view.innerHeight, bounds.bottom)

  let child = element
  for (let parent = composedParent(child); parent; parent = composedParent(parent)) {
    const position = view.getComputedStyle(child).position
    // A positioned surface may escape a scrollport between it and its containing block.
    if (position === 'absolute' || position === 'fixed') {
      const block = child instanceof HTMLElement ? child.offsetParent : null
      if (block && block !== parent) parent = block
      else if (position === 'fixed' && !block) break
    }
    child = parent
    if (parent.matches('html,body')) continue
    const style = view.getComputedStyle(parent)
    const horizontal = clipsOverflow.has(style.overflowX)
    const vertical = clipsOverflow.has(style.overflowY)
    if (!horizontal && !vertical) continue
    const rect = parent.getBoundingClientRect()
    const scaleX =
      parent instanceof HTMLElement && parent.offsetWidth ? rect.width / parent.offsetWidth : 1
    const scaleY =
      parent instanceof HTMLElement && parent.offsetHeight ? rect.height / parent.offsetHeight : 1
    const clipLeft = rect.left + parent.clientLeft * scaleX
    const clipTop = rect.top + parent.clientTop * scaleY
    if (horizontal) {
      left = Math.max(left, clipLeft)
      right = Math.min(right, clipLeft + parent.clientWidth * scaleX)
    }
    if (vertical) {
      top = Math.max(top, clipTop)
      bottom = Math.min(bottom, clipTop + parent.clientHeight * scaleY)
    }
  }
  return right > left && bottom > top
    ? { left, top, right, bottom, width: right - left, height: bottom - top }
    : undefined
}

function composedParent(element: Element) {
  return element.assignedSlot ?? element.parentElement ?? (element.getRootNode() as ShadowRoot).host
}

/** The panel still has to be a visible, bounded, non-modal surface when a rule runs. */
export function isPopupPanel(panel: Element): boolean {
  if (
    panel.matches('html,body,main') ||
    panel.closest(modal + ',' + protectedInput) ||
    panel.querySelector(modal + ',' + protectedInput) ||
    !visible(panel)
  )
    return false
  for (let el: Element | null = panel, depth = 0; el && depth < 5; el = el.parentElement, depth++) {
    if (isExcludedPopupSurface(el)) return false
  }
  const view = panel.ownerDocument.defaultView
  if (!view) return true
  const bounds = popupBounds(panel)
  return (
    !!bounds && bounds.width < view.innerWidth * 0.68 && bounds.height < view.innerHeight * 0.85
  )
}
