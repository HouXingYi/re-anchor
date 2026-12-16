import { accessibleName, roleOf, type DomRoot } from '@re-anchor/matcher'
import { simpleClass } from './anchors'
import { buttonToken, pointerButton, popoverTrigger, primaryHeading, safeText } from './controls'
import { generate } from './locator'
import type { Candidate } from './strategies'

// 主标题的文字和按钮上的计数属于页面内容。仅当控件有唯一的结构定位时才允许这些值变化。
export function structuralControl(el: Element): Candidate | undefined {
  const heading = el.matches(primaryHeading) && roleOf(el) === 'heading'
  const classes = heading
    ? [simpleClass(el)].filter((s): s is string => !!s)
    : [...el.classList].filter(
        (token) => buttonToken.test(token) && /^[a-z][a-z_-]{2,64}$/i.test(token),
      )
  if (
    !heading &&
    (!classes.some((token) => /[_-]/.test(token)) || !(pointerButton(el) || popoverTrigger(el)))
  )
    return
  if (
    classes.some((token) =>
      /secret|private|token|password|credential|cookie|auth|session/i.test(token),
    )
  )
    return
  const tag = CSS.escape(el.localName)
  const level = heading && tag !== 'h1' ? '[role=heading][aria-level="1"]' : ''
  const css =
    tag +
    level +
    classes
      .slice(0, 3)
      .map((token) => '.' + CSS.escape(token))
      .join('')
  if ((el.getRootNode() as DomRoot).querySelectorAll(css).length !== 1) return
  const { fingerprint } = generate(el)
  if (fingerprint.identity) return
  const target = fingerprint.target
  target.css = [css]
  target.must.push({ kind: 'self', css }, { kind: 'visible', equals: true })
  target.signals = []
  if (!heading) {
    const label = accessibleName(el)
    if (label && !/\d[\d.,]*\s*(?:万|亿|[kmb])?$/i.test(label)) {
      if (safeText(label) !== label) return
      target.must.push({ kind: 'name', equals: label })
    }
    if (!label && el.querySelector('svg')) target.must.push({ kind: 'descendant', css: 'svg' })
  }
  return {
    name: heading ? '页面主标题' : '自定义按钮',
    explanation: heading
      ? '按页面主标题的结构定位，允许标题文字变化。'
      : '核对按钮结构和可见性，允许计数变化。',
    fingerprint,
    count: 1,
  }
}
