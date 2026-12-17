/**
 * @file 抗动态文案/数字徽标变化的结构唯一控件定位器（面向页面主标题与自定义按钮）。
 *
 * 上下游位置：
 * - 上游：由 `discovery/resolve-groups.ts` 在单元素解析时优先尝试调用。
 * - 下游：依赖 `locator/anchors.ts`、`discovery/controls.ts` 与 `locator/locator.ts`，
 *   针对“换页即变文字的页面主标题（`h1`）”及“带实时数字计数的唯一自定义按钮（如 `订阅 6881`、无文字搜索图标）”，
 *   仅在当前 DOM 根内结构选择器全局唯一时产出容忍内容变动的稳定候选；一旦出现同结构副本立即失配防误伤。
 */
import { accessibleName, roleOf, type DomRoot } from '@re-anchor/matcher'
import { simpleClass } from './anchors'
import {
  buttonToken,
  pointerButton,
  popoverTrigger,
  primaryHeading,
  safeText,
} from '../discovery/controls'
import { generate } from './locator'
import type { Candidate } from './strategies'

/**
 * 为具备全局唯一结构锚点的页面主标题或自定义按钮生成结构优先候选：
 * - 主标题（`h1` / `[role=heading][aria-level="1"]`）：允许标题文字随详情页切换而变化；
 * - 自定义按钮（命中 `pointerButton` 或 `popoverTrigger` 且含带分隔符的按钮语义类名）：
 *   若名称末尾带实时计数（如 `6881`、`1.2万`、`99k`）则放开名称校验以容忍计数刷新；
 *   若名称不含计数（如显式静态文案）则继续保留 `name` 强校验；无文字且含 `<svg>` 时校验图标后代。
 *
 * @param el 单个目标元素
 * @returns 唯一结构候选；不具备唯一安全结构锚点或已带业务行身份时返回 `undefined`
 */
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
  // 最多拼接前 3 个安全按钮类名，避免冗余样式词造成脆弱耦合
  const css =
    tag +
    level +
    classes
      .slice(0, 3)
      .map((token) => '.' + CSS.escape(token))
      .join('')
  // 严格要求结构选择器在当前 DOM 根内全局唯一；一旦出现同结构副本，运行期将立即拒绝匹配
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
