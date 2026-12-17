/**
 * 本文件职责：
 * 提供静态页面快照的安全净化渲染（`renderFrozen`）与离线挂载（`mountSnapshot`）能力，
 * 同时兼容冻结 HTML 字符串与受限结构化 DOM 树两种快照格式。
 *
 * 在本地验证/回归测试中的作用：
 * 供 `src/browser/runner.ts` 在 `/empty` 冻结容器及隔离实验室中使用，
 * 在完全剥离脚本、危险属性与原生交互的前提下还原静态现场并重写指纹作用域，
 * 以安全、可重复地执行静态快照回归验证与误选排查。
 */
import type { FingerprintV1 } from '@re-anchor/matcher'

/**
 * 受限结构化 DOM 树节点定义，用于无原始 HTML 的轻量静态样本重建。
 */
type Tree = { tag: string; attrs?: Record<string, string>; children?: Tree[]; text?: string }

/**
 * 静态现场快照数据结构，支持冻结 HTML（`html`）或结构化节点树（`tree`）二选一。
 */
export type Snapshot = {
  /** 采集保存的页面冻结 HTML 文本 */
  html?: string
  /** 结构化节点树表示 */
  tree?: Tree
  /** 预期命中的节点 `data-ra-id` 列表 */
  expected?: string[]
  /** 采集时是否因体量上限发生截断 */
  truncated?: boolean
  /** 是否在当前局部根下直接验证，忽略原跨根 Shadow/Frame 路径 */
  localRoot?: boolean
}

/**
 * 对冻结 HTML 快照执行严格净化并渲染到当前文档 `document.body`。
 * 始终配合响应头 CSP 与断网实验室分区运行，绝不将存储的 HTML 拼接到可执行脚本中。
 *
 * 安全净化措施：
 * 1. 校验体积不超过 8,000,000 字符，并用离线 `DOMParser` 解析；
 * 2. 移除所有脚本、嵌入式框架、元信息、外链及 SVG 动画标签；
 * 3. 剥离所有 `on*` 事件处理属性、外链资源属性与危险协议（`javascript:`/`data:`/`file:`）的 `href`；
 * 4. 将 `<head>` 中的内联 `<style>` 迁入 `<body>` 并仅同步白名单 body 属性；
 * 5. 在捕获阶段拦截点击、提交、键盘、右键菜单与拖拽事件，使页面彻底呈惰性只读状态。
 *
 * @param snapshot - 包含冻结 `html` 的快照对象。
 * @param markExpected - 为 `true` 时用蓝色描边高亮 `snapshot.expected` 对应的元素并滚动居中。
 */
export function renderFrozen(snapshot: Snapshot, markExpected = false) {
  if (!snapshot.html || snapshot.html.length > 8_000_000) throw Error('页面快照缺失或超出上限')
  const doc = new DOMParser().parseFromString(snapshot.html, 'text/html')
  // 删除所有可执行、可发请求或可篡改上下文的危险标签。
  doc
    .querySelectorAll(
      'base,meta,script,link,frame,iframe,object,embed,applet,portal,template,noscript,svg animate,svg set',
    )
    .forEach((e) => e.remove())
  // 遍历全部元素，清理事件属性、资源加载属性及不安全的 href。
  for (const el of doc.querySelectorAll('*')) {
    for (const a of Array.from(el.attributes)) {
      if (
        /^(?:on|src|xlink:|action|formaction|autofocus|contenteditable|target|ping|download|popover|is$)/i.test(
          a.name,
        )
      )
        el.removeAttribute(a.name)
      if (a.name === 'href' && (!el.matches('a') || /^\s*(javascript|data|file):/i.test(a.value)))
        el.removeAttribute(a.name)
    }
  }
  // 保留页面内联样式表以还原布局与可见性。
  doc.head.querySelectorAll('style').forEach((style) => doc.body.prepend(style))
  document.body.replaceChildren(...Array.from(doc.body.childNodes))
  // 仅同步展示相关的白名单 body 属性，避免继承非预期的事件或自定义状态。
  for (const name of ['class', 'id', 'style', 'dir']) {
    document.body.removeAttribute(name)
    if (doc.body.hasAttribute(name)) document.body.setAttribute(name, doc.body.getAttribute(name)!)
  }
  // 全局捕获拦截交互事件，确保冻结快照中的按钮、链接与表单无法触发导航或默认动作。
  const stop = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const name of ['click', 'auxclick', 'submit', 'keydown', 'contextmenu', 'dragstart'])
    document.addEventListener(name, stop, true)
  if (markExpected) {
    const keys = new Set(snapshot.expected)
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-ra-id]')).filter((el) =>
      keys.has(el.dataset.raId!),
    )
    for (const node of nodes) node.style.setProperty('outline', '3px solid #3767ef', 'important')
    nodes[0]?.scrollIntoView({ block: 'center' })
  }
}

/**
 * 将静态快照挂载到当前文档，并改写指纹 `fp.scope` 使其适配本地测试容器来源。
 *
 * - 若快照携带 `html`，走冻结 HTML 净化路径，并在 `localRoot` 为真时清空跨根声明；
 * - 若快照为结构化 `tree`，拒绝被截断或包含跨根路径的样本，校验 512KB 体积与 2000 节点 / 64 层深度预算后，
 *   严格按标签白名单与属性白名单重建 DOM 树。
 *
 * @param snapshot - 待挂载的静态快照对象。
 * @param fp - 待评估的指纹副本，挂载成功后会将其 `scope.origin` 与 `scope.pathPrefix` 重定向到当前容器页。
 */
export function mountSnapshot(snapshot: Snapshot, fp: FingerprintV1) {
  if (snapshot.html) {
    renderFrozen(snapshot)
    fp.scope.origin = location.origin
    fp.scope.pathPrefix = '/'
    if (snapshot.localRoot) fp.scope.roots = []
    return
  }
  if (snapshot.truncated || !snapshot.tree || fp.scope.roots.length)
    throw Error('静态样本被截断或不包含跨根上下文')
  if (JSON.stringify(snapshot.tree).length > 524288) throw Error('样本体积超限')

  // 节点预算属于单个样本。仅根据许可的标签与属性重建，禁止执行采集页脚本。
  let remaining = 2000

  /**
   * 递归将白名单内的 `Tree` 节点重建为安全 DOM 元素；非白名单标签降级为 `div`。
   *
   * @param row - 当前结构化节点描述。
   * @param depth - 当前递归层级（上限 64 层）。
   * @returns 重建完成的 DOM 元素。
   */
  function rebuild(row: Tree, depth = 0): Element {
    if (--remaining < 0 || depth > 64) throw Error('样本超过 2,000 节点或 64 层')
    const node = document.createElement(
      /^(section|div|main|a|span|b|button|input|form|label|tr|td|th|table|tbody|li|ul|p|article|aside|header|footer|nav|strong|small|em|i|h[1-6])$/.test(
        row.tag,
      )
        ? row.tag
        : 'div',
    )
    for (const [key, value] of Object.entries(row.attrs || {})) {
      if (
        /^(id|name|type|role|class|title|disabled|hidden|aria-[a-z-]+|data-[a-z0-9-]+)$/.test(key)
      )
        node.setAttribute(key, String(value))
    }
    if (row.text) node.textContent = row.text
    for (const child of row.children || []) node.append(rebuild(child, depth + 1))
    return node
  }

  document.body.replaceChildren(rebuild(snapshot.tree))
  fp.scope.origin = location.origin
  fp.scope.pathPrefix = '/'
}
