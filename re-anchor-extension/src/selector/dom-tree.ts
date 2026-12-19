/**
 * @file 面向 CSS 选择器 Agent 的轻量 DOM 树清洗提取器与点选局部冻结快照生成器。
 *
 * 核心职责：
 * 1. `extractDomTree()`：将当前页面（优先覆盖当前点选元素周边、顶部导航与可视主区域）清洗为紧凑可读的 HTML 骨架，
 *    仅保留写 CSS 选择器所需的关键属性与截断短文本，剔除 script/style/svg 路径/隐藏节点与敏感密码值，
 *    并在当前点选元素上标注临时属性 `data-ra-picked="1"`；
 * 2. `capturePickedContext()`：在用户点选（或 F8 采集 hover 浮层）那一毫秒冻结局部 HTML 片段，
 *    保证即使鼠标移开右侧对话框导致悬停下拉菜单卸载，AI 依然能清晰看到该菜单的完整 DOM 结构。
 */
import { visible } from '@re-anchor/matcher'
import { isSensitive, safeText } from '../discovery/controls'

/** 清洗 DOM 树时保留的高价值属性白名单。 */
const KEEP_ATTRS = [
  'id',
  'class',
  'role',
  'aria-label',
  'aria-expanded',
  'aria-controls',
  'aria-haspopup',
  'href',
  'type',
  'name',
  'placeholder',
  'title',
  'alt',
  'data-testid',
  'data-test',
  'data-hpc',
  'data-asin',
  'data-action',
  'data-target',
]

/** 完全跳过的非视觉噪声标签。 */
const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'link',
  'meta',
  'head',
  'br',
  'hr',
])

/** 属性值中禁止透传的敏感关键词。 */
const PRIVATE_ATTR = /secret|token|password|credential|cookie|signature|access[-_]?key/i

/** 转义 HTML 属性值中的引号与尖括号。 */
function escAttr(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

/** 序列化单个元素的精简属性字符串。 */
function formatAttrs(el: Element, isPicked: boolean) {
  const parts: string[] = []
  if (isPicked) parts.push('data-ra-picked="1"')
  for (const name of KEEP_ATTRS) {
    let val = el.getAttribute(name)?.trim()
    if (!val) continue
    if (PRIVATE_ATTR.test(val)) continue
    if (name === 'href') {
      if (/^javascript:/i.test(val)) continue
      if (val.length > 100) val = val.split(/[?#]/, 1)[0].slice(0, 100)
    } else if (name === 'class') {
      val = val.replace(/\s+/g, ' ').slice(0, 120)
    } else {
      val = val.replace(/\s+/g, ' ').slice(0, 80)
    }
    if (val) parts.push(`${name}="${escAttr(val)}"`)
  }
  return parts.length ? ' ' + parts.join(' ') : ''
}

/** 提取元素自身的直接短文本节点（不递归子元素，避免父子文本重复膨胀）。 */
function directText(el: Element) {
  if (isSensitive(el)) return ''
  let text = ''
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) text += ' ' + (node.textContent || '')
  }
  const cleaned = safeText(text).replace(/\s+/g, ' ').trim()
  return cleaned.length > 60 ? cleaned.slice(0, 60) + '…' : cleaned
}

/** 递归序列化一棵 DOM 子树，严格受字符预算与深度上限保护。 */
function serializeSubtree(
  root: Element,
  picked: Element | undefined,
  budget: { remaining: number },
  depth = 0,
  maxDepth = 14,
  requireVisible = true,
): string {
  if (budget.remaining <= 0 || depth > maxDepth) return ''
  const tag = root.localName
  if (SKIP_TAGS.has(tag)) return ''
  if (root.id === 're-anchor-overlay' || root.hasAttribute('data-re-anchor-overlay')) return ''
  if (requireVisible && tag !== 'body' && !visible(root)) return ''
  if (tag === 'svg') return '<svg/>'

  const isPicked = root === picked
  const attrs = formatAttrs(root, isPicked)
  const text = directText(root)
  const open = `<${tag}${attrs}>`
  const close = `</${tag}>`
  budget.remaining -= open.length + close.length + text.length
  if (budget.remaining <= 0) return ''

  const childrenHtml: string[] = []
  const kids = Array.from(root.children)
  // 若当前容器是超长同构列表（如 50 张卡片），优先保留点选分支及前 8 项代表，既省 Token 又能让 AI 看懂列表结构
  let omitted = 0
  let keptCount = 0
  for (const child of kids) {
    if (budget.remaining <= 200) {
      omitted++
      continue
    }
    const containsPicked = picked ? child === picked || child.contains(picked) : false
    if (!containsPicked && kids.length > 14 && keptCount >= 8) {
      omitted++
      continue
    }
    const chunk = serializeSubtree(child, picked, budget, depth + 1, maxDepth, requireVisible)
    if (chunk) {
      childrenHtml.push(chunk)
      keptCount++
    }
  }
  if (omitted > 0 && budget.remaining > 32) {
    const note = `<!-- +${omitted} more siblings -->`
    budget.remaining -= note.length
    childrenHtml.push(note)
  }

  if (!text && !childrenHtml.length) {
    // 无属性无文本的纯空装饰 div/span 跳过，减少噪音
    if (!attrs && (tag === 'div' || tag === 'span' || tag === 'i')) return ''
    return `<${tag}${attrs}/>`
  }
  return `${open}${text}${childrenHtml.join('')}${close}`
}

/**
 * 提取当前文档的清洗后精简 DOM 树（供 AI 编写和改写 CSS 选择器）。
 *
 * @param doc 当前文档对象
 * @param picked 可选：当前点选中的存活 DOM 节点（将标注 `data-ra-picked="1"`）
 * @param maxChars 最大输出字符预算（默认 24000）
 */
export function extractDomTree(doc: Document, picked?: Element, maxChars = 24000): string {
  const body = doc.body
  if (!body) return ''
  const budget = { remaining: maxChars }
  return serializeSubtree(body, picked, budget, 0, 14, true)
}

/**
 * 在点选或 F8 采集瞬间，冻结当前元素的局部上下文 HTML 片段（最多向上回溯 4 层祖先或浮层容器）。
 * 即使随后鼠标移走导致 hover 菜单卸载，AI 依然可从该片段准确读取菜单内部结构。
 *
 * @param el 被点选的真实 DOM 节点
 * @param maxChars 最大输出字符预算（默认 6000）
 */
export function capturePickedContext(el: Element, maxChars = 6000): string {
  let container: Element = el
  for (let i = 0; i < 4 && container.parentElement; i++) {
    const parent = container.parentElement
    if (parent.matches('html,body')) break
    container = parent
    // 遇到明确的浮层/弹窗/列表/导航边界即停止向上扩大，保持局部聚焦
    if (
      parent.matches(
        '[role=menu],[role=listbox],[role=dialog],[role=tooltip],nav,header,section,ul,ol,table,form',
      )
    )
      break
  }
  const budget = { remaining: maxChars }
  return serializeSubtree(container, el, budget, 0, 8, false)
}
