import type { FingerprintV1 } from '@re-anchor/matcher'

type Tree = { tag: string; attrs?: Record<string, string>; children?: Tree[]; text?: string }

export type Snapshot = { tree: Tree; truncated?: boolean }

export function mountSnapshot(snapshot: Snapshot, fp: FingerprintV1) {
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
