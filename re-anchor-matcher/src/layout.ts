import { visible } from './dom.js'
import type { LayoutGroup } from './types.js'

// 只接受紧密、完整的矩形。容忍亚像素取整，不把两组相隔很远的卡片拼起来。
const close = (a: number, b: number) => Math.abs(a - b) <= 2
const compact = (gap: number, size: number) => gap >= -1 && gap <= Math.min(size * 0.45, 64)
const maxChildren = 240
type Tile = { el: Element; rect: DOMRect }

function rectangle(tiles: Tile[]) {
  if (!tiles.length || tiles.length > 36) return
  tiles.sort((a, b) => a.rect.top - b.rect.top)
  const lines: Tile[][] = []
  for (const tile of tiles) {
    const row = lines.at(-1)
    if (row && close(row[0].rect.top, tile.rect.top)) row.push(tile)
    else lines.push([tile])
  }
  const rows = lines.length,
    columns = lines[0].length
  if (rows > 6 || columns > 6) return
  for (const [i, line] of lines.entries()) {
    if (line.length !== columns) return
    line.sort((a, b) => a.rect.left - b.rect.left)
    for (const [j, { rect }] of line.entries()) {
      if (
        rect.width < 48 ||
        rect.height < 36 ||
        !close(rect.width, lines[0][0].rect.width) ||
        !close(rect.left, lines[0][j].rect.left) ||
        !close(rect.bottom, line[0].rect.bottom)
      )
        return
      if (j && !compact(rect.left - line[j - 1].rect.right, rect.width)) return
      if (i && !compact(rect.top - lines[i - 1][j].rect.bottom, rect.height)) return
    }
  }
  const { left, top } = lines[0][0].rect
  const { right, bottom } = lines[rows - 1][columns - 1].rect
  const bounds = { left, top, right, bottom, width: right - left, height: bottom - top }
  return { rows, columns, bounds, nodes: lines.flat().map((t) => t.el) }
}

function intersects(a: DOMRect, b: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) {
  return (
    a.width > 0 &&
    a.height > 0 &&
    a.left < b.right - 1 &&
    a.right > b.left + 1 &&
    a.top < b.bottom - 1 &&
    a.bottom > b.top + 1
  )
}

export function layoutBounds(nodes: Element[]) {
  const parent = nodes[0]?.parentElement
  if (
    !parent ||
    parent.childElementCount > maxChildren ||
    nodes.some((el) => el.parentElement !== parent)
  )
    return
  const grid = rectangle(nodes.map((el) => ({ el, rect: el.getBoundingClientRect() })))
  if (!grid) return
  const members = new Set(nodes)
  for (const sibling of parent.children) {
    if (!members.has(sibling) && intersects(sibling.getBoundingClientRect(), grid.bounds)) return
  }
  return grid.bounds
}

// 采集与生效共用同一几何判定。只取大图同一高度区间内的直接兄弟，
// 不依赖标题、DOM 顺序或绝对坐标。换一批内容仍可命中，换行后则重新核对。
export function adjacentGrid(anchor: Element, side: LayoutGroup['side']) {
  const parent = anchor.parentElement
  if (!parent || parent.childElementCount > maxChildren || !visible(anchor)) return
  const source = anchor.getBoundingClientRect()
  const band = {
    top: source.top,
    bottom: source.bottom,
    left: side === 'right' ? source.right : -Infinity,
    right: side === 'left' ? source.left : Infinity,
  }
  const tiles: Tile[] = []
  for (const el of parent.children) {
    if (el === anchor) continue
    const rect = el.getBoundingClientRect()
    if (!intersects(rect, band)) continue
    if (rect.top < source.top - 2 || rect.bottom > source.bottom + 2 || !visible(el)) return
    tiles.push({ el, rect })
    if (tiles.length > 36) return
  }
  const grid = rectangle(tiles)
  if (!grid || grid.rows < 2 || grid.columns < 2) return
  const { bounds } = grid
  const gap = side === 'right' ? bounds.left - source.right : source.left - bounds.right
  if (
    !close(bounds.top, source.top) ||
    !close(bounds.bottom, source.bottom) ||
    !compact(gap, tiles[0].rect.width)
  )
    return
  return grid
}

export function layoutSize(layout: LayoutGroup) {
  return (
    layout.cells?.length ?? (layout.row ? 1 : layout.rows) * (layout.column ? 1 : layout.columns)
  )
}

export function resolveLayoutGroup(parent: Element, layout: LayoutGroup) {
  if (parent.childElementCount > maxChildren) return
  const anchors = Array.from(parent.children).filter((el) => el.matches(layout.anchorCss))
  if (anchors.length !== 1) return
  const grid = adjacentGrid(anchors[0], layout.side)
  if (!grid || grid.rows !== layout.rows || grid.columns !== layout.columns) return
  if (layout.cells) {
    const selected = new Set(
      layout.cells.map(({ row, column }) => (row - 1) * grid.columns + column - 1),
    )
    return grid.nodes.filter((_, index) => selected.has(index))
  }
  return grid.nodes.filter(
    (_, i) =>
      (!layout.row || Math.floor(i / grid.columns) + 1 === layout.row) &&
      (!layout.column || (i % grid.columns) + 1 === layout.column),
  )
}
