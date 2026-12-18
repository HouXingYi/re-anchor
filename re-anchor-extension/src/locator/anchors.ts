/**
 * @file 稳定 DOM 锚点选择器生成器、属性过滤器与 Open Shadow 根链解析工具。
 *
 * 上下游位置：
 * - 上游：被扩展各层（`content/*`、`picker/*`、`discovery/*`、`locator/*`）广泛引用。
 * - 下游：封装 `@medv/finder` 与自定义稳定锚点规则，确保生成的 iframe 宿主、Open Shadow 宿主、
 *   区域容器与控件锚点绝不依赖易碎的状态类名、私密业务属性或 `:nth-child` 绝对序号。
 */
import { finder } from '@medv/finder'
import type { DomRoot, RootHop } from '@re-anchor/matcher'
import type { Scope } from '../protocol/wire'

/** 视为稳定操作/测试标识的属性名白名单（如 `data-op`、`data-action`、`data-testid`、`name`）。 */
export const actionKeys = [
  'data-op',
  'data-action',
  'data-command',
  'data-act',
  'data-testid',
  'data-test',
  'name',
]

/** 易变状态类名、CSS-in-JS / 框架自动生成前缀及 4 位以上哈希数字的排除正则。 */
const volatile = /^(active|selected|disabled|loading|is-|css-|ant-|ng-)|[0-9]{4,}/i

/**
 * 识别 CSS Modules 风格随机哈希类名（如 `anchor__PSAOdR`、`Title__aBcDe`、`ListItem-module__ul--v8`），
 * 仅过滤含 `module__` 或 `__` 后包含大写字母/数字高熵后缀的类名，保留纯小写词的标准 BEM 语义类（如 `item__title`、`kit-popover__reference`）。
 */
export const moduleHashClass =
  /(?:module__[A-Za-z0-9_-]{3,}|__(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{4,})/

/**
 * 返回元素 `classList` 中全部安全、简洁、非易变且非 CSS Modules 哈希的稳定语义类名列表（2~65 字符）。
 *
 * @param el 目标元素
 * @returns 稳定语义类名数组
 */
export const stableClasses = (el: Element) =>
  Array.from(el.classList).filter(
    (s) => /^[a-z_][a-z0-9_-]{1,64}$/i.test(s) && !volatile.test(s) && !moduleHashClass.test(s),
  )

/**
 * 从元素 `classList` 中挑选首个安全、简洁、非易变且非 CSS Modules 哈希的类名（2~65 字符）。
 * 当哈希类排在前面（如 `Title__aBcDe product-title`）时自动跳过哈希类，继续命中后面的稳定语义类。
 *
 * @param el 目标元素
 * @returns 首个稳定语义类名；无符合条件类名时返回 `undefined`
 */
export const simpleClass = (el: Element) => stableClasses(el)[0]

/**
 * 判断元素 `id` 是否适合作为跨刷新稳定的选择器锚点：
 * 要求字母/下划线开头、非易变前缀、非 React `useId()` 自动生成模式（`_r_..._` / `_R_..._`），
 * 且不以数字结尾（排除框架自动递增生成的 ID）。
 *
 * @param str 元素的 `id` 字符串
 * @returns 是否为稳定公共 ID
 */
export const stableId = (str: string) =>
  /^[a-z_][a-z0-9_-]{1,64}$/i.test(str) &&
  !volatile.test(str) &&
  !/^_[rR]_[a-z0-9]+_/.test(str) &&
  !/\d$/.test(str)

/**
 * 判断 `data-*` 属性名是否适合作为业务行键（`unitKey`）或稳定数据锚点：
 * 排除操作键、安全敏感词（令牌/密码/签名/邮箱/手机号/客户/地址等）、易变状态/序号/库存/价格字段，
 * 以及每次页面刷新都会重新生成的瞬态标识（`uuid`/`guid`/`trace`/`request-id`/`render`/`impression` 等）。
 *
 * @param key 属性名
 * @returns 是否为安全稳定的业务数据键
 */
export const dataKey = (key: string) =>
  /^data-[a-z][a-z0-9_-]{0,50}$/.test(key) &&
  !actionKeys.includes(key) &&
  !/secret|password|token|signature|sign|access[-_]?key|credential|cookie|spm|^data-v-|phone|mail|customer|address|user|auth|session|nonce|track|react|vue|style|state|index|position|ordinal|offset|status|count|rank|stock|price|quantity|uuid|guid|trace|req(?:uest)?[-_]?id|render|instance|ephemeral|random|temp|impression|cel[-_]?widget/.test(
    key,
  )

/** 校验属性值仅包含安全字母/数字/下划线/连字符且长度 `1..80`，防止注入或大段动态文案进入选择器。 */
export const safeAttr = (value: string) => /^[\p{Letter}\d_-]{1,80}$/u.test(value)

/** 构造经过 `CSS.escape` 转义的属性精确匹配选择器 `[name="value"]`。 */
export const attr = (name: string, value: string) =>
  '[' + CSS.escape(name) + '="' + CSS.escape(value) + '"]'

/** 校验 `css` 在 `el` 所属的当前 DOM 根内是否唯一且精确命中 `el`。 */
function unique(el: Element, css: string) {
  const hits = (el.getRootNode() as DomRoot).querySelectorAll(css)
  return hits.length === 1 && hits[0] === el
}

/**
 * 为文档内节点（特别是 `iframe` 宿主、Open Shadow 宿主、业务容器与独立控件）生成唯一且稳定的 CSS 锚点：
 * 1. 按优先级依次尝试安全 `data-*`/操作属性、稳定 `#id`、稳定 `tag.class`、`iframe` 的公开 `src` 路径与 `title`、纯标签名；
 * 2. 若仍不唯一且位于顶层文档 `body` 内，调用 `@medv/finder` 在 30ms / 100 次路径检查预算内生成组合选择器，
 *    但严格拒绝任何包含 `:nth-`/`:first-`/`:last-` 的顺序依赖选择器；
 * 3. 仍无法唯一稳定定位时抛出 `AMBIGUOUS_ROOT`，绝不退化为脆弱序号。
 *
 * @param el 待生成唯一锚点的元素
 * @returns 在当前 DOM 根内唯一命中该元素的稳定 CSS 选择器
 */
// 定位文档或组件根时不能依赖碰巧相同的兄弟顺序。
export function anchor(el: Element): string {
  const tag = CSS.escape(el.localName)
  const choices = [tag]
  if (el.matches('iframe')) {
    const path = (el.getAttribute('src') ?? '').split(/[?#]/, 1)[0]
    if (
      path &&
      path.length <= 180 &&
      /^(?:(?:https?:)?\/\/[a-z0-9.-]+(?::\d+)?)?[a-z0-9_~./-]+$/i.test(path)
    ) {
      const escaped = CSS.escape(path)
      choices.unshift(
        'iframe:is([src="' + escaped + '"],[src^="' + escaped + '?"],[src^="' + escaped + '#"])',
      )
    }
    const title = el.getAttribute('title')
    if (title && safeAttr(title)) choices.unshift('iframe' + attr('title', title))
  }
  const cls = simpleClass(el)
  if (cls) choices.unshift(tag + '.' + CSS.escape(cls))
  if (stableId(el.id)) choices.unshift('#' + CSS.escape(el.id))
  for (const { name, value } of Array.from(el.attributes)) {
    if ((dataKey(name) || actionKeys.includes(name)) && safeAttr(value))
      choices.unshift(attr(name, value))
  }
  for (const selector of choices) if (unique(el, selector)) return selector
  if (el.getRootNode() === document && document.body?.contains(el)) {
    try {
      const generated = finder(el, {
        root: document.body,
        idName: stableId,
        className: (s) => !volatile.test(s),
        attr: (k, v) => actionKeys.includes(k) && safeAttr(v),
        maxNumberOfPathChecks: 100,
        timeoutMs: 30,
      })
      if (!/:nth-|:first-|:last-/.test(generated) && unique(el, generated)) return generated
    } catch {
      /* 无法生成有界且稳定的组合选择器时交由下方统一抛错 */
    }
  }
  throw Error('AMBIGUOUS_ROOT')
}

/**
 * 沿 `getRootNode()` 自内向外提取元素在当前文档内穿越的全部 Open Shadow 宿主链（顺序为从外到内）。
 *
 * @param el 位于常规 DOM 或任意层 Open Shadow DOM 内的元素
 * @returns `openShadow` 根跳点数组（位于普通文档内时为空数组）
 */
export function shadowPath(el: Element) {
  const roots: RootHop[] = []
  let root = el.getRootNode()
  while (root instanceof ShadowRoot) {
    roots.unshift({ kind: 'openShadow', host: { css: anchor(root.host) } })
    root = root.host.getRootNode()
  }
  return roots
}

/**
 * 在目标文档本地解析指纹的 Open Shadow 根链并返回最内层 `DomRoot`。
 * 跨 frame 路由已由后台 Service Worker（`background/routes.ts`）完成并裁剪，此处仅校验本地
 * `origin`/`pathPrefix` 并逐级进入唯一的 `openShadow` 宿主；如遇越界或宿主缺失/歧义立即抛错。
 *
 * @param scope 裁剪后的本地文档作用域
 * @param onRoot 可选回调，每进入一层 Open Shadow 根时触发（供预览会话追加 `MutationObserver` 监听）
 * @returns 最终目标所在的 `Document` 或 `ShadowRoot`
 */
// 工作线程已进入目标 frame，此处只解析该文档内的开放组件。
export function localRoot(scope?: Scope, onRoot?: (root: DomRoot) => void) {
  let root: DomRoot = document
  if (
    scope &&
    (location.origin !== scope.origin || !location.pathname.startsWith(scope.pathPrefix))
  )
    throw Error('OUTSIDE_SCOPE')
  for (const hop of scope?.roots ?? []) {
    const hosts: NodeListOf<Element> = root.querySelectorAll(hop.host.css)
    if (hop.kind !== 'openShadow' || hosts.length !== 1 || !hosts[0].shadowRoot)
      throw Error('ROOT_UNAVAILABLE')
    root = hosts[0].shadowRoot
    onRoot?.(root)
  }
  return root
}
