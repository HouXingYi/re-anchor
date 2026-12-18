/**
 * @file 模块标题提取与“标题-区域归属”证据判定器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`、`discovery/regions.ts`、`discovery/card-groups.ts`、
 *   `discovery/resolve-groups.ts` 与 `locator/semantic.ts` 调用。
 * - 下游：依赖 `locator/anchors.ts` 的稳定类名过滤与 `discovery/controls.ts` 的安全文本/敏感性判断，
 *   为同构榜单、多栏推荐区和同结构表格提供“按局部标题消歧”的稳定锚点证据。
 */
import { visible } from '@re-anchor/matcher'
import { simpleClass } from '../locator/anchors'
import {
  actionableCustomControl,
  interactive,
  isPageSurface,
  isSensitive,
  safeText,
} from './controls'

/** 标准语义标题元素选择器（`h1`~`h6` 及 `[role=heading]`）。 */
export const headingSelector = 'h1,h2,h3,h4,h5,h6,[role=heading]'

/** 扩展标题候选选择器（在标准语义标题外兼容常见的非语义 `*title*`/`*heading*` 类名节点）。 */
const marker = headingSelector + ',[class*="title" i],[class*="heading" i]'

/** 禁止拼入标题路径选择器的敏感类名正则。 */
const privateClass =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

/** 标题节点距离其所属模块容器的最大相对层级深度上限，防止误抓深层单张卡片的小标题。 */
const maxDepth = 5

/**
 * 解析鼠标点中的文本叶子是否属于一个独立标题：
 * 若落在标题内部的链接、原生控件或显式动作控件（如 `[data-action]` 下拉按钮）上，仍以交互控件为准；
 * 落在纯标题文字上则向上取完整标题节点。
 *
 * @param leaf 事件命中的最内层元素
 * @returns 可见且非整页表面的标题元素；否则返回 `undefined`
 */
export function pointedHeading(leaf: Element) {
  if (leaf.closest(interactive + ',' + actionableCustomControl)) return
  const title = leaf.closest(headingSelector) ?? leaf.closest(marker)
  if (!title || !visible(title) || isPageSurface(title)) return
  if (
    !title.matches(headingSelector) &&
    title.querySelector(interactive + ',' + actionableCustomControl)
  )
    return
  return title
}

/**
 * 提取适合作为区域身份锚点的静态标题文本：
 * - 排除位于交互控件内、包含交互控件或属于敏感区域的节点；
 * - 经 NFKC 规范化后长度 `1..80`、至少含一个字母/汉字、无脱敏替换、无邮箱/时间戳（如 `12:34`）或 32 位以上随机串。
 *
 * @param el 候选标题元素
 * @returns 安全且稳定的标题文本；不合格返回 `undefined`
 */
function headingText(el: Element) {
  if (el.closest(interactive) || el.querySelector(interactive) || isSensitive(el)) return
  const text = (el.textContent || '').normalize('NFKC').trim().replace(/\s+/gu, ' ')
  if (!text || text.length > 80 || !/\p{Letter}/u.test(text) || safeText(text) !== text) return
  if (/[<>@]|(?:\d{1,2}:){1,2}\d{2}|[a-z0-9_-]{32,}/i.test(text)) return
  return text
}

/** 构造相对路径中的单步选择器段（`tag` 或 `tag.safeClass`）。 */
function segment(el: Element) {
  const cls = simpleClass(el)
  return CSS.escape(el.localName) + (cls && !privateClass.test(cls) ? '.' + CSS.escape(cls) : '')
}

/**
 * 在候选内容模块容器内寻找最靠近容器根的唯一模块标题，并返回可用于 `region.heading` 的 `:scope > ...` 相对路径。
 * - 排除 `sub-title` 副标题与包含子标题的包裹层；
 * - 优先选取深度最浅、其次语义标题（`h1~h6/[role=heading]`）优先；
 * - 若同一最浅深度和同语义级别存在多个并列标题，无法确定哪一个代表整块区域，拒绝按 DOM 顺序猜测。
 *
 * @param area 候选内容模块容器
 * @returns 唯一最佳标题的相对 CSS 路径、规范文本、在容器下的顶层分支节点及排序元信息；无法唯一确定则返回 `undefined`
 */
export function moduleHeading(area: Element) {
  const possible = []
  for (const node of area.querySelectorAll(marker)) {
    // 描述副标题也常带有 title 字样，不能把单张卡片的文案当作整个分区的标题。
    if (
      !node.matches(headingSelector) &&
      (node.querySelector(marker) || /sub[-_]?title/i.test(node.getAttribute('class') || ''))
    )
      continue
    const equals = headingText(node)
    if (!equals || !visible(node)) continue
    const path: string[] = []
    let branch = node
    for (
      ;
      branch.parentElement && branch.parentElement !== area && path.length < maxDepth;
      branch = branch.parentElement
    )
      path.unshift(segment(branch))
    if (branch.parentElement !== area || path.length >= maxDepth) continue
    path.unshift(segment(branch))
    const css = ':scope > ' + path.join(' > ')
    possible.push({
      css,
      equals,
      branch,
      depth: path.length,
      semantic: node.matches(headingSelector),
    })
  }
  // 同层的多个标题无法确定哪个对应整块，不按 DOM 出现次序挑选。
  possible.sort((a, b) => a.depth - b.depth || Number(b.semantic) - Number(a.semantic))
  const [best, next] = possible
  if (!best || (next && best.depth === next.depth && best.semantic === next.semantic)) return
  return best
}

/**
 * 判断用户点击位置是否归属于某个带标题的内容模块：
 * 点击可以落在模块容器本身、标题分支内，或模块内最多 3 层深度以内的唯一结构子区（如榜单列表间隙）；
 * 若沿途遇到同类重复兄弟（例如多个并列卡片项），说明点击落在重复项背景上，禁止借用公共父标题扩大成整块。
 *
 * @param clicked 用户点击的节点
 * @param area 候选模块容器
 * @param titleBranch 模块标题所在的一级子分支
 * @returns 本次点击是否应归并到该带标题模块
 */
export function belongsToHeading(clicked: Element, area: Element, titleBranch: Element) {
  if (area === clicked || titleBranch.contains(clicked)) return true
  let current = clicked
  for (let i = 0; i < 3 && current.parentElement; i++, current = current.parentElement) {
    if (current.parentElement.querySelectorAll(':scope > ' + segment(current)).length !== 1)
      return false
    if (current.parentElement === area) return true
  }
  return false
}
