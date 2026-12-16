import { visible } from '@re-anchor/matcher'
import { simpleClass } from './anchors'
import { interactive, isPageSurface, isSensitive, safeText } from './controls'

export const headingSelector = 'h1,h2,h3,h4,h5,h6,[role=heading]'
const marker = headingSelector + ',[class*="title" i],[class*="heading" i]'
const privateClass =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i
const maxDepth = 5

/** 标题内的链接或按钮仍以控件为准，点到普通文字则取完整标题。 */
export function pointedHeading(leaf: Element) {
  if (leaf.closest(interactive)) return
  const title = leaf.closest(headingSelector) ?? leaf.closest(marker)
  if (!title || !visible(title) || isPageSurface(title)) return
  if (!title.matches(headingSelector) && title.querySelector(interactive)) return
  return title
}

function headingText(el: Element) {
  if (el.closest(interactive) || el.querySelector(interactive) || isSensitive(el)) return
  const text = (el.textContent || '').normalize('NFKC').trim().replace(/\s+/gu, ' ')
  if (!text || text.length > 80 || !/\p{Letter}/u.test(text) || safeText(text) !== text) return
  if (/[<>@]|(?:\d{1,2}:){1,2}\d{2}|[a-z0-9_-]{32,}/i.test(text)) return
  return text
}

function segment(el: Element) {
  const cls = simpleClass(el)
  return CSS.escape(el.localName) + (cls && !privateClass.test(cls) ? '.' + CSS.escape(cls) : '')
}

/** 只考虑模块内靠近容器的独立标题，排除卡片链接及标题栏中的“更多”等操作。 */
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

/** 点击可以落在标题的子节点、标题栏空白处或相邻的列表内部。仅在同一模块内
 * 向外归并；重复卡片的背景不能借用它们的公共父标题。 */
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
