/**
 * @file CSS-First 唯一选择器生成器（借鉴 `@medv/finder` 与原插件 `finder-faster.ts` 思路）。
 *
 * 设计目标：
 * - 100% 永不拒选：对页面上任意可见元素（包括 React CSS Modules 随机哈希类名、嵌套匿名 `<div>`、
 *   `<h1>` 介绍区、重复瀑布流卡片、悬停浮层菜单），都能在极短时间内生成合法且唯一的 CSS 选择器；
 * - 稳定性优先：优先使用稳定属性（`data-testid`、`data-hpc`、`data-asin`、`aria-label`、`name`、`role`、干净 `href`）、
 *   稳定非随机 `#id`、可读非哈希 `.class`；遇到纯哈希类或匿名容器时平滑退化到结构路径（`:nth-of-type`），
 *   同时额外产出备用选择器（`fallbackSelectors`）用于主路径失配时兜底。
 */
import type { DomRoot } from '@re-anchor/matcher'

/** 允许优先进入属性选择器的高稳定语义属性集合。 */
const preferredAttrs = [
  'data-testid',
  'data-test',
  'data-cy',
  'data-hpc',
  'data-asin',
  'aria-label',
  'name',
  'role',
  'type',
  'placeholder',
  'title',
]

/** 过滤含令牌、会话、密码等敏感词元的属性值，绝不把凭据写入选择器。 */
const sensitiveValue =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

/** 检测明显的 CSS Modules / 构建随机哈希类名（如 `Intro__content__klpGdB`、`css-1x9abc`）。 */
const hashClass = /(?:__[a-z0-9_-]{5,}$|^[a-z]{1,4}-[a-z0-9]{5,}$|_[a-z0-9]{6,}$)/i

/** 检测明显的随机 ID（如 React `useId` 的 `_R_9j8l_`、`:r1:`、长数字或 UUID）。 */
const randomId = /(?:^[_:][Rr][a-z0-9_]+:?$|\d{6,}|[0-9a-f]{8}-[0-9a-f]{4})/

type Token = { expr: string; penalty: number }

/** 判断单个 CSS 选择器在指定根内是否精确命中且仅命中目标元素。 */
function isUnique(css: string, target: Element, root: DomRoot) {
  try {
    const found = root.querySelectorAll(css)
    return found.length === 1 && found[0] === target
  } catch {
    return false
  }
}

/** 计算元素在其父节点中同类标签的 1 基序号。 */
function nthOfTypeIndex(el: Element) {
  const parent = el.parentElement
  if (!parent) return 1
  let index = 0
  for (const child of Array.from(parent.children)) {
    if (child.localName === el.localName) {
      index++
      if (child === el) return index
    }
  }
  return 1
}

/** 计算元素在其父节点中所有子元素的 1 基序号。 */
function nthChildIndex(el: Element) {
  const parent = el.parentElement
  if (!parent) return 1
  return Array.from(parent.children).indexOf(el) + 1
}

/** 从 `a[href]` 提取适合写入 CSS 的短安全路径（跳过过长、带敏感参数或 `javascript:` 链接）。 */
function safeHrefSelector(el: Element) {
  if (el.localName !== 'a') return
  const raw = el.getAttribute('href')?.trim()
  if (!raw || raw === '#' || /^javascript:/i.test(raw) || sensitiveValue.test(raw)) return
  const [path] = raw.split(/[?#]/, 1)
  if (!path || path.length > 100 || path === '/') return
  if (/["'\\]/.test(path)) return
  return raw === path ? `a[href="${path}"]` : `a[href^="${path}"]`
}

/** 为单个 DOM 节点按稳定性优先级生成候选 CSS 片段列表。 */
function nodeTokens(el: Element, allowId = true, allowClass = true): Token[] {
  const tag = CSS.escape(el.localName)
  const tokens: Token[] = []

  // 1. 稳定 ID（最高优先级）
  if (allowId && el.id && !randomId.test(el.id) && !sensitiveValue.test(el.id)) {
    tokens.push({ expr: '#' + CSS.escape(el.id), penalty: 0 })
  }

  // 2. 高语义属性（如 data-testid / data-hpc / aria-label / name）
  for (const attr of preferredAttrs) {
    const value = el.getAttribute(attr)?.trim()
    if (!value || value.length > 80 || sensitiveValue.test(value) || /[\n\r"\\]/.test(value))
      continue
    const expr = `[${attr}="${value}"]`
    tokens.push({ expr, penalty: attr.startsWith('data-') ? 1 : 2 })
    tokens.push({ expr: tag + expr, penalty: attr.startsWith('data-') ? 2 : 3 })
  }

  // 3. 安全链接路径
  const hrefExpr = safeHrefSelector(el)
  if (hrefExpr) tokens.push({ expr: hrefExpr, penalty: 2 })

  // 4. CSS 类名（优先非哈希稳定类名，其次允许哈希类名作为降级而非拒选）
  if (allowClass && el.classList.length) {
    const stable: string[] = []
    const hashed: string[] = []
    for (const cls of Array.from(el.classList)) {
      if (!cls || cls.length > 80 || sensitiveValue.test(cls) || /[:[\]/!]/.test(cls)) continue
      if (hashClass.test(cls)) hashed.push(cls)
      else stable.push(cls)
    }
    for (const cls of stable.slice(0, 3)) {
      tokens.push({ expr: '.' + CSS.escape(cls), penalty: 2 })
      tokens.push({ expr: tag + '.' + CSS.escape(cls), penalty: 3 })
    }
    if (stable.length >= 2) {
      tokens.push({
        expr: tag + '.' + CSS.escape(stable[0]) + '.' + CSS.escape(stable[1]),
        penalty: 4,
      })
    }
    for (const cls of hashed.slice(0, 2)) {
      tokens.push({ expr: tag + '.' + CSS.escape(cls), penalty: 6 })
    }
  }

  // 5. 纯标签名与结构序号兜底
  tokens.push({ expr: tag, penalty: 8 })
  const typeIdx = nthOfTypeIndex(el)
  tokens.push({ expr: `${tag}:nth-of-type(${typeIdx})`, penalty: 12 })
  const childIdx = nthChildIndex(el)
  tokens.push({ expr: `${tag}:nth-child(${childIdx})`, penalty: 16 })

  tokens.sort((a, b) => a.penalty - b.penalty)
  return tokens
}

/** 构造从 `body`（或当前根）出发的完整确定性结构路径，保证 100% 必中兜底。 */
export function buildFullPath(target: Element, root: DomRoot): string {
  const parts: string[] = []
  let current: Element | null = target
  while (current && (current as Node) !== root && !current.matches('html,body')) {
    const tag = CSS.escape(current.localName)
    const parent: Element | null = current.parentElement
    if (
      parent &&
      Array.from(parent.children).filter((c) => c.localName === current!.localName).length > 1
    ) {
      parts.unshift(`${tag}:nth-of-type(${nthOfTypeIndex(current)})`)
    } else {
      parts.unshift(tag)
    }
    current = parent
  }
  const prefix = root instanceof Document ? 'body > ' : ''
  return prefix + parts.join(' > ')
}

/**
 * 为目标元素寻找一条尽可能短且稳定的唯一 CSS 选择器。
 *
 * 搜索策略（控制在 ~30ms 预算内）：
 * 1. 先检查目标自身最稳定片段（`#id` / `[data-*]` / `.class` / `a[href]`）是否全局唯一；
 * 2. 若不唯一，沿祖先链向上寻找最近的稳定锚点（最多 10 层），组合 `祖先 片段` 或精确子链 `祖先 > ... > 目标`；
 * 3. 若预算耗尽仍未找到更短唯一选择器，返回确定性结构路径 `buildFullPath`（100% 保证命中）。
 */
function findShortestUnique(
  target: Element,
  root: DomRoot,
  options: { allowId?: boolean; allowClass?: boolean; timeoutMs?: number } = {},
): string {
  const { allowId = true, allowClass = true, timeoutMs = 120 } = options
  const start = performance.now()
  const selfTokens = nodeTokens(target, allowId, allowClass)

  // 1. 自身直接唯一（如 #id、[data-hpc="true"]、.header-logged-out）
  for (const token of selfTokens) {
    if (token.penalty <= 6 && isUnique(token.expr, target, root)) return token.expr
  }

  // 2. 借用单个祖先锚点做后代限定（例如 `header a[href="/pricing"]` 或 `#feed div.card:nth-of-type(3)`）
  const ancestors: Element[] = []
  for (
    let p: Element | null = target.parentElement;
    p && (p as Node) !== root && !p.matches('html,body') && ancestors.length < 10;
    p = p.parentElement
  ) {
    ancestors.push(p)
  }

  let best: { css: string; score: number } | undefined
  for (let depth = 0; depth < ancestors.length; depth++) {
    if (performance.now() - start > timeoutMs) break
    const ancTokens = nodeTokens(ancestors[depth], allowId, allowClass).slice(0, 5)
    for (const anc of ancTokens) {
      for (const self of selfTokens.slice(0, 8)) {
        const joiner = depth === 0 ? ' > ' : ' '
        const css = anc.expr + joiner + self.expr
        const score = anc.penalty + self.penalty + depth
        if (best && score >= best.score) continue
        if (isUnique(css, target, root)) best = { css, score }
      }
    }
    if (best && best.score <= 14) return best.css
  }
  if (best) return best.css

  // 3. 逐层构造紧凑直接子链（遇到稳定锚点即截断），避免动辄整页 15 层长路径
  const chain: string[] = []
  let current: Element | null = target
  while (current && (current as Node) !== root && !current.matches('html,body')) {
    const tokens = nodeTokens(current, allowId, allowClass)
    const preferred =
      tokens.find((t) => t.penalty <= 3) ?? tokens.find((t) => t.penalty === 12) ?? tokens[0]
    chain.unshift(preferred.expr)
    const candidate = chain.join(' > ')
    if (isUnique(candidate, target, root)) return candidate
    if (performance.now() - start > timeoutMs) break
    current = current.parentElement
  }

  // 4. 终极确定性兜底
  return buildFullPath(target, root)
}

/**
 * 为被点选的 DOM 元素生成主 CSS 选择器与去重后的备用路径列表（参考原插件多路径策略）。
 *
 * @param target 目标 DOM 元素
 * @returns 主选择器 `selector` 与备用选择器列表 `fallbackSelectors`
 */
export function generateCssSelectors(target: Element): {
  selector: string
  fallbackSelectors: string[]
} {
  const root = target.getRootNode() as DomRoot
  const primary = findShortestUnique(target, root, { allowId: true, allowClass: true })
  const candidates = new Set<string>([primary])

  // 补充一条不依赖类名的路径（对抗发版换 CSS Modules 哈希类）与一条完整结构路径
  const noClass = findShortestUnique(target, root, {
    allowId: true,
    allowClass: false,
    timeoutMs: 60,
  })
  if (noClass && isUnique(noClass, target, root)) candidates.add(noClass)

  const full = buildFullPath(target, root)
  if (full && isUnique(full, target, root)) candidates.add(full)

  const list = Array.from(candidates)
  return {
    selector: list[0],
    fallbackSelectors: list.slice(1),
  }
}
