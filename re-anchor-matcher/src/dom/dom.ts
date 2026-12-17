/**
 * @fileoverview 底层 DOM 原语、无障碍语义解析与特征求值模块。
 *
 * 本文件职责：
 * - 提供文本 NFKC 空白归一化（`normalized`）、无障碍名称计算（`accessibleName` 及快速路径优化）、
 *   ARIA/原生角色解析（`roleOf`）以及元素渲染/可见性判断（`rendered` / `visible`）。
 * - 实现 `Feature` 特征规则树的递归求值（`satisfies` / `createCandidateMatcher`），并支持单次查询
 *   内按需缓存 `label[for]` 目标索引以提升长列表性能。
 * - 提供按 `Document` 缓存的原生 CSS 选择器语法预校验（`validateCSS`），以及沿 `scope.roots`
 *   穿透开放 ShadowRoot 与同源 iframe 的根链解析（`walkRoots`）。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：被 `src/core/resolve.ts`、`src/dom/scope.ts`、`src/dom/candidates.ts`、`src/dom/selection.ts`、
 *   `src/matchers/layout.ts`、`src/matchers/popup.ts` 广泛调用；同时部分原语经 `src/index.ts` 对外导出。
 * - 下游：依赖 `dom-accessibility-api` 执行 W3C AccName / ARIA Role 规范计算，依赖
 *   `src/core/compiler.ts` 的 `MatcherError` 抛出非法选择器异常。
 */

import { computeAccessibleName, getRole } from 'dom-accessibility-api'
import { MatcherError } from '../core/compiler.js'
import type { DomRoot, Feature, Plan } from '../types.js'

/**
 * 对文本执行 NFKC 兼容性归一化（统一全角/半角与兼容字符）、去除首尾空白并折叠连续空白为单空格。
 */
export const normalized = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ')

/** 判断给定带 `id` 的表单/交互控件是否被同根下的 `label[for]` 关联的查询回调 */
type LabelLookup = (control: Element) => boolean

/**
 * 判断元素是否满足“简单纯文本按钮/链接/选项”快速名称路径条件。
 *
 * 性能与正确性权衡：
 * 原生 `<label>` 既能通过 `for` 属性关联，也能在外层包裹控件。
 * 只有能严格排除子元素、`aria-owns`、外层 `<label>` 及 `label[for]` 关联时，
 * 才可直接读取 `textContent`，避免在千行列表中对每个按钮调用完整的 `computeAccessibleName` 遍历文档。
 */
function simpleTextControl(element: Element, hasLabel?: LabelLookup) {
  if (element.children.length || element.hasAttribute('aria-owns')) return false
  if ('labels' in element) {
    if (element.closest('label')) return false
    if (element.id && (!hasLabel || hasLabel(element))) return false
  }
  return element.matches('button, a, [role="button"], [role="option"]')
}

/**
 * 计算元素的归一化可访问名称。
 * 严格保持 W3C 优先级：`aria-labelledby` 最高，其次 `aria-label`，再次通过快速路径或
 * `computeAccessibleName` 计算关联标签/子树文本，最终回退到 `textContent`。
 */
function nameOf(element: Element, hasLabel?: LabelLookup) {
  const aria = element.getAttribute('aria-label')
  if (!element.hasAttribute('aria-labelledby')) {
    if (aria?.trim()) return normalized(aria)
    if (simpleTextControl(element, hasLabel) && element.textContent?.trim())
      return normalized(element.textContent)
  }
  return normalized(computeAccessibleName(element) || element.textContent || '')
}

/**
 * 对外公开的元素可访问名称计算函数（归一化后返回）。
 *
 * @param element 目标 DOM 元素
 * @returns 经 NFKC 与空白归一化后的可访问名称
 */
export function accessibleName(element: Element) {
  return nameOf(element)
}

/**
 * 获取元素的语义角色：优先使用 `dom-accessibility-api` 解析显式/原生 ARIA 角色，
 * 若无语义角色则退化为元素的小写标签名 `localName`。
 */
export const roleOf = (el: Element) => getRole(el) ?? el.localName

/**
 * 判断元素是否已参与页面渲染（并在 `requireSize = true` 时要求具备可见正尺寸）。
 *
 * 设计原因：
 * 空列表的容器可能已正常挂载并参与布局，但高度为 0；容器是否就绪需结合加载标记和空态证据判定
 * （调用 `rendered(area, false)`）。而用户可直接点击/操作的具体目标元素则必须具有非零宽高
 * （调用 `visible(el)` 即 `rendered(el, true)`）。
 *
 * @param el 待检查的 DOM 元素
 * @param requireSize 是否要求至少存在一个宽高均大于 0 的布局矩形，默认 `false`
 * @returns 元素是否满足渲染/可见性要求
 */
export function rendered(el: Element, requireSize = false) {
  if (!el.isConnected || el.closest('[hidden],[aria-hidden="true"]')) return false
  const view = el.ownerDocument.defaultView
  // 脱离浏览视口的静态文档环境（如部分离屏/DOMParser 测试场景）无布局引擎，视为已渲染
  if (!view) return true
  const style = view.getComputedStyle(el)
  if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0')
    return false
  // `display: contents` 元素自身无盒模型矩形，但子内容正常参与渲染
  if (style.display === 'contents') return true
  // 借助现代浏览器原生 `checkVisibility` 同步捕获祖先透明（`opacity: 0`）、`content-visibility` 等级联隐藏
  if (
    typeof el.checkVisibility === 'function' &&
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return false
  const rects = el.getClientRects()
  return requireSize
    ? Array.from(rects).some((rect) => rect.width > 0 && rect.height > 0)
    : !!rects.length
}

/**
 * 判断元素是否对用户可见（已渲染、未被祖先隐藏/透明，且至少拥有一个正宽高布局框）。
 *
 * @param el 目标 DOM 元素
 * @returns 元素是否可见
 */
export function visible(el: Element) {
  return rendered(el, true)
}

/**
 * 创建绑定到单次候选搜索轮次的特征匹配器，内置懒加载的 `label[for]` 索引。
 *
 * 作用域说明：候选均来自同一文档或 ShadowRoot，但其关联 `<label for="...">` 可能位于业务区域之外；
 * 仅当本轮查询确实遇到带 `id` 的简单控件时才在根内扫描一次 `label[for]`，且绝不跨 DOM 变更
 * 或同步事件复核复用该缓存。
 *
 * @returns 绑定了本轮 `label[for]` 快速索引的特征断言函数
 */
export function createCandidateMatcher() {
  let labelTargets: Set<string> | undefined
  function hasLabel(control: Element) {
    if (!labelTargets) {
      const root = control.getRootNode() as DomRoot
      const labels = root.querySelectorAll<HTMLLabelElement>('label[for]')
      labelTargets = new Set(Array.from(labels, (label) => label.htmlFor))
    }
    return labelTargets.has(control.id)
  }
  return (el: Element, rule: Feature, boundary: Element | DomRoot) =>
    testFeature(el, rule, boundary, hasLabel)
}

/**
 * 对单个 DOM 元素执行特征规则断言（对外经 `src/index.ts` 别名为 `matchesFeature` 导出）。
 *
 * @param el 待断言的候选元素
 * @param rule 特征规则（支持原子特征与 `any`/`all`/`not` 递归组合）
 * @param boundary 结构类特征（`ancestor`/`adjacent`）不得越过的查找边界
 * @returns 元素是否满足该特征规则
 */
export function satisfies(el: Element, rule: Feature, boundary: Element | DomRoot) {
  return testFeature(el, rule, boundary)
}

/**
 * `Feature` 规则树内部递归求值实现。
 */
function testFeature(
  el: Element,
  rule: Feature,
  boundary: Element | DomRoot,
  hasLabel?: LabelLookup,
): boolean {
  switch (rule.kind) {
    case 'role':
      return roleOf(el) === rule.equals
    case 'tag':
      return el.localName === rule.equals
    case 'text':
      return normalized(el.textContent || '') === normalized(rule.equals)
    case 'name':
      return nameOf(el, hasLabel) === normalized(rule.equals)
    case 'attribute':
      return el.getAttribute(rule.name) === rule.equals
    case 'ancestor': {
      // 从父节点向上查找匹配祖先，且必须位于 `boundary` 内部（包含 `boundary` 自身）
      const ancestor = el.parentElement?.closest(rule.css)
      return !!ancestor && boundary.contains(ancestor)
    }
    case 'adjacent':
      // 检查紧邻的前后兄弟元素，并确保不越出当前边界
      return [el.nextElementSibling, el.previousElementSibling].some(
        (s) => s?.matches(rule.css) && boundary.contains(s),
      )
    case 'descendant':
      return !!el.querySelector(rule.css)
    case 'layoutDescendant':
      // 只排除没有布局框的后代（如 `hidden` 或 `display: none`）；
      // 透明（`opacity: 0`）或 `aria-hidden` 的上传/覆盖控件仍占据布局框并可响应用户输入，因此必须检出。
      for (const child of el.querySelectorAll(rule.css)) {
        if (
          child.ownerDocument.defaultView
            ? child.getClientRects().length > 0
            : !child.closest('[hidden]')
        )
          return true
      }
      return false
    case 'visible':
      return visible(el) === rule.equals
    case 'self':
      return el.matches(rule.css)
    case 'not':
      return !testFeature(el, rule.condition, boundary, hasLabel)
    case 'all':
      return rule.conditions.every((c) => testFeature(el, c, boundary, hasLabel))
    case 'any':
      return rule.conditions.some((c) => testFeature(el, c, boundary, hasLabel))
  }
}

/** 按目标文档缓存已通过原生 CSS 语法检验的 `Plan`，避免每次查询重复创建临时节点测试 */
const checked = new WeakMap<Document, WeakSet<Plan>>()

/**
 * 使用目标文档原生的 `Element.prototype.matches` 一次性校验计划中的所有 CSS 选择器语法。
 * 若存在任意非法选择器，抛出 `MatcherError('INVALID_SELECTOR', ...)`。
 *
 * @param plan 编译后的执行计划
 * @param doc 当前查询所在文档
 */
export function validateCSS(plan: Plan, doc: Document) {
  let cache = checked.get(doc)
  if (cache?.has(plan)) return
  const scratch = doc.createElement('div')
  try {
    for (const selector of plan.selectors) scratch.matches(selector)
  } catch (error) {
    throw new MatcherError('INVALID_SELECTOR', String(error))
  }
  if (!cache) checked.set(doc, (cache = new WeakSet()))
  cache.add(plan)
}

/**
 * 校验文档 URL 作用域，并按 `scope.roots` 从外到内逐层穿透开放 ShadowRoot 与同源 iframe。
 *
 * 安全原则：
 * - 不得猜测 Closed ShadowRoot 或跨源 iframe 的内部 DOM；
 * - 任一跳点命中多个宿主时返回 `AMBIGUOUS_ROOT`，宿主缺失/不可进入/iframe 来源不符时返回 `ROOT_UNAVAILABLE`；
 * - 始终返回截至失败点为止已途经的 `roots` 数组，供观察器在已存在的外层根上继续监听后续挂载。
 *
 * @param plan 编译后的执行计划
 * @param base 起始文档根
 * @returns 成功时返回 `{ roots, root }`；失败时返回 `{ roots, error, index? }`
 */
export function walkRoots(plan: Plan, base: DomRoot) {
  const doc = base.ownerDocument ?? (base as Document)
  validateCSS(plan, doc)
  const { scope } = plan.bundle
  const url = doc.location
  const roots = [base]
  if (url && (scope.origin !== url.origin || !url.pathname.startsWith(scope.pathPrefix))) {
    return { roots, error: 'OUTSIDE_SCOPE' }
  }
  let root = base
  for (const [index, hop] of scope.roots.entries()) {
    const hosts = root.querySelectorAll(hop.host.css)
    // 宿主必须全局唯一；0 个表示尚未挂载，大于 1 个表示宿主歧义
    if (hosts.length !== 1)
      return { roots, error: hosts.length ? 'AMBIGUOUS_ROOT' : 'ROOT_UNAVAILABLE', index }
    const host = hosts[0]
    // Closed ShadowRoot 的 `shadowRoot` 为 `null`，跨源 iframe 的 `contentDocument` 为 `null`
    const child =
      hop.kind === 'openShadow' ? host.shadowRoot : (host as HTMLIFrameElement).contentDocument
    if (!child) return { roots, error: 'ROOT_UNAVAILABLE', index }
    if (hop.kind === 'frame') {
      const target = (child as Document).location
      if (
        !target ||
        target.origin !== hop.origin ||
        (hop.pathHint && !target.pathname.startsWith(hop.pathHint))
      ) {
        return { roots, error: 'ROOT_UNAVAILABLE', index }
      }
    }
    roots.push(child)
    root = child
  }
  return { roots, root }
}
