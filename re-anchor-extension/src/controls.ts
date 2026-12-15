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

/** 先拿到真正可操作的控件。只有同尺寸、同位置且没有其他内容的包装层才允许向上合并。 */
export function clickable(original: Element) {
  const control = original.closest(interactive) ?? original.closest(customControl)
  let current = control ?? original
  if (!control && getComputedStyle(current).cursor === 'pointer') {
    while (
      current.parentElement &&
      !current.parentElement.matches('body,html,main') &&
      getComputedStyle(current.parentElement).cursor === 'pointer'
    )
      current = current.parentElement
  }
  const bounds = current.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return current
  while (current.parentElement) {
    const wrapper = current.parentElement
    if (
      !wrapper.matches('div,span,i,b,label') ||
      isPageSurface(wrapper) ||
      wrapper.children.length !== 1 ||
      [...wrapper.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim())
    )
      break
    const rect = wrapper.getBoundingClientRect()
    if (
      Math.abs(rect.left - bounds.left) > 1 ||
      Math.abs(rect.top - bounds.top) > 1 ||
      Math.abs(rect.width - bounds.width) > 1 ||
      Math.abs(rect.height - bounds.height) > 1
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

/** 点击时只信任实际事件目标。鼠标移动后可能突然出现登录弹层，不能沿用悬停对象。 */
export function isPageSurface(el: Element) {
  if (el.matches('html,body')) return true
  if (el.matches(interactive)) return false
  if (el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) return true
  if (!el.matches('div,section,article,aside,main,header,footer,nav,form')) return false
  if (
    /(?:^|[\s_-])(?:popover|mask|backdrop|overlay|modal)(?:$|[\s_-])/i.test(
      el.id + ' ' + el.className,
    )
  )
    return true
  const rect = el.getBoundingClientRect()
  return rect.width >= innerWidth * 0.7 && rect.height >= innerHeight * 0.55
}
