import type { FingerprintV1 } from '@re-anchor/matcher'

type Tree = { tag: string; attrs?: Record<string, string>; children?: Tree[]; text?: string }

export type Snapshot = {
  html?: string
  tree?: Tree
  expected?: string[]
  truncated?: boolean
  localRoot?: boolean
}

// Kept behind CSP and a network-denying lab partition. Never concatenate stored HTML into executable script.
export function renderFrozen(snapshot: Snapshot, markExpected = false) {
  if (!snapshot.html || snapshot.html.length > 8_000_000) throw Error('页面快照缺失或超出上限')
  const doc = new DOMParser().parseFromString(snapshot.html, 'text/html')
  doc
    .querySelectorAll(
      'base,meta,script,link,frame,iframe,object,embed,applet,portal,template,noscript,svg animate,svg set',
    )
    .forEach((e) => e.remove())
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
  doc.head.querySelectorAll('style').forEach((style) => doc.body.prepend(style))
  document.body.replaceChildren(...Array.from(doc.body.childNodes))
  for (const name of ['class', 'id', 'style', 'dir']) {
    document.body.removeAttribute(name)
    if (doc.body.hasAttribute(name)) document.body.setAttribute(name, doc.body.getAttribute(name)!)
  }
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
