export const safeText = (value: string) =>
  value
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(
      /(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|\d{6,}|(?:token|password|cookie|bearer|密码|验证码|口令)\s*[:=：]?\s*\S*/gi,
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
  'button,a[href],input,textarea,select,summary,[role=button],[role=option],[role=tab],[role=menuitem],[contenteditable=true]'
export const clickable = (original: Element) => original.closest(interactive) || original
