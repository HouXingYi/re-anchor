import { landmarkSelector } from './landmarks'

export const safeText = (value: string) =>
  value
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(
      /(?:(?:https?:)?\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|\d{6,}|(?:token|password|cookie|bearer|secret|signature|access[-_]?key|密码|验证码|口令)\s*[:=：]?\s*\S*/gi,
      '[脱敏]',
    )
export const isSensitive = (el: Element) =>
  !!el.closest(
    'input[type=password],input[type=file],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^="cc-"]',
  ) ||
  /pass(word|wd)?|token|secret|captcha|credential|otp|密码|验证码|支付|信用卡/i.test(
    ['id', 'name', 'autocomplete', 'placeholder', 'aria-label']
      .map((k) => el.getAttribute(k))
      .join(' '),
  )
export const interactive =
  'button,a[href],input,textarea,select,summary,[role=link],[role=button],[role=option],[role=tab],[role=menuitem],[contenteditable=true]'
export const customControl =
  '[onclick],[role=checkbox],[role=switch],[data-action],[data-command],[tabindex="0"],div[title],span[title]'
export const primaryHeading = 'h1,[role=heading][aria-level="1"]'
export const buttonToken = /(?:^|[\s_-])(?:btn|button)(?:$|[\s_-])/i

function compact(rect: DOMRect) {
  return rect.width > 0 && rect.width <= 560 && rect.height > 0 && rect.height <= 120
}

/** CSS 指针可被后代继承。取独立的控件边界，避免同时收录内层文字、图标和外层卡片。 */
export function pointerButton(el: Element) {
  const view = el.ownerDocument.defaultView
  if (!view || !(el instanceof HTMLElement)) return false
  const style = view.getComputedStyle(el)
  if (style.cursor !== 'pointer' || style.pointerEvents === 'none') return false
  if (
    el.matches('[role]') ||
    el.closest(interactive + ',' + customControl + ',' + primaryHeading + ',[inert]') ||
    el.querySelector(interactive + ',[onclick],[data-action],[data-command]') ||
    (el.parentElement && view.getComputedStyle(el.parentElement).cursor === 'pointer')
  )
    return false
  const rect = el.getBoundingClientRect()
  return (
    compact(rect) &&
    rect.bottom > 0 &&
    rect.top < view.innerHeight &&
    rect.right > 0 &&
    rect.left < view.innerWidth
  )
}

export function iconButtonName(el: Element) {
  const area = el.closest('form,[role=search]') ?? el.parentElement
  if (!area || area.matches('body,html')) return '图标按钮'
  const field = area.querySelector(
    'input[type=search],[role=searchbox],input[type=text],input:not([type])',
  )
  if (!field || isSensitive(field)) return '图标按钮'
  const box = el.getBoundingClientRect(),
    input = field.getBoundingClientRect()
  if (
    !input.width ||
    box.top >= input.bottom ||
    box.bottom <= input.top ||
    Math.max(input.left - box.right, box.left - input.right) > 48
  )
    return '图标按钮'
  if (
    field.matches('input[type=search],[role=searchbox]') ||
    area.matches('[role=search]') ||
    /(?:^|[\s_-])search(?:$|[\s_-])/i.test(el.className)
  )
    return '搜索按钮'
  return '输入框旁的图标按钮'
}

/** 先拿到真正可操作的控件。只有同尺寸、同位置且没有其他内容的包装层才允许向上合并。 */
export function clickable(original: Element) {
  const control = original.closest(interactive) ?? original.closest(customControl)
  let current = control ?? original
  if (!control && getComputedStyle(current).cursor === 'pointer') {
    while (
      current.parentElement &&
      !current.parentElement.matches('body,html,main') &&
      !current.parentElement.querySelector(interactive + ',' + customControl) &&
      getComputedStyle(current.parentElement).cursor === 'pointer'
    )
      current = current.parentElement
  }
  const bounds = current.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return current
  while (current.parentElement) {
    const wrapper = current.parentElement
    if (
      wrapper.matches('body,html,main,[inert]') ||
      isPageSurface(wrapper) ||
      isSensitive(wrapper) ||
      [...wrapper.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim())
    )
      break
    const rect = wrapper.getBoundingClientRect()
    const sameBox =
      Math.abs(rect.left - bounds.left) <= 1 &&
      Math.abs(rect.top - bounds.top) <= 1 &&
      Math.abs(rect.width - bounds.width) <= 1 &&
      Math.abs(rect.height - bounds.height) <= 1
    // 有边框的父节点比内容框略大，仍要求左上角与实际内容重合。
    const fitsInside =
      current instanceof HTMLElement &&
      current.offsetWidth === wrapper.clientWidth &&
      current.offsetHeight === wrapper.clientHeight &&
      Math.abs(rect.left + wrapper.clientLeft - bounds.left) <= 1 &&
      Math.abs(rect.top + wrapper.clientTop - bounds.top) <= 1
    if (!sameBox && !fitsInside) break
    if (
      [...wrapper.children].some(
        (sibling) =>
          sibling !== current &&
          (sibling.getClientRects().length ||
            sibling.matches(interactive) ||
            sibling.querySelector(interactive)),
      )
    )
      break
    current = wrapper
  }
  return current
}

/** 仅保留数字和标准绘制命令，不复制任何 SVG 事件、样式、资源引用。 */
export function iconPath(path: Element) {
  const d = path.getAttribute('d')?.trim()
  return d && /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]{1,480}$/.test(d) ? d : undefined
}

const surfaceToken = /(?:^|[\s_-])(?:popover|mask|backdrop|overlay|modal)(?:$|[\s_-])/i
const triggerToken = /(?:^|[\s_-])popover[_-]+(?:reference|trigger)(?=\s|$)/gi

/** 部分组件库在触发器和浮层本体上共用 popover 前缀。只豁免明确的独立触发器。 */
export function popoverTrigger(el: Element) {
  const labels = el.id + ' ' + el.className
  const rest = labels.replace(triggerToken, ' ')
  if (rest === labels || surfaceToken.test(rest)) return false
  if (
    el.matches('[popover],[role=tooltip],[role=menu],[role=dialog],[aria-modal=true]') ||
    el.querySelector(interactive) ||
    !compact(el.getBoundingClientRect())
  )
    return false
  const style = getComputedStyle(el)
  return (
    style.pointerEvents !== 'none' &&
    (style.cursor === 'pointer' ||
      buttonToken.test(rest) ||
      el.matches('[tabindex="0"],[onclick],[aria-haspopup]'))
  )
}

/** 点击时只信任实际事件目标。鼠标移动后可能突然出现登录弹层，不能沿用悬停对象。 */
export function isPageSurface(el: Element) {
  if (el.matches('html,body')) return true
  if (el.matches(interactive)) return false
  if (el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) return true
  if (!el.matches(landmarkSelector + ',div,main,form') && !el.localName.includes('-')) return false
  if (surfaceToken.test(el.id + ' ' + el.className)) return !popoverTrigger(el)
  const rect = el.getBoundingClientRect()
  return rect.width >= innerWidth * 0.7 && rect.height >= innerHeight * 0.55
}
