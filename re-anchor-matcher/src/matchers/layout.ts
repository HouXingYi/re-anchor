/**
 * @fileoverview 相邻矩形网格布局组（LayoutGroup）几何识别与成员解析模块。
 *
 * 本文件职责：
 * - 依据真实渲染几何矩形（`getBoundingClientRect`）识别紧邻锚点元素（如轮播大图）一侧、
 *   与锚点同高度带对齐的紧凑 N×M 矩形卡片网格（`adjacentGrid`）。
 * - 提供所选元素集合的矩形包围盒校验（`layoutBounds`）、期望卡位数量计算（`layoutSize`）
 *   以及按行列或精确 `(row, column)` 卡位解析目标成员列表（`resolveLayoutGroup`）。
 * - 采集端与运行时匹配引擎共用同一套几何阈值与判定规则，确保“换一批”卡片内容轮换后仍可稳定命中，
 *   一旦发生网格折行、尺寸错位或结构破坏则立刻返回失败触发重新核对。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/core/resolve.ts` 调用 `resolveLayoutGroup` 收敛候选集合；同时 `adjacentGrid`、
 *   `layoutBounds`、`layoutSize` 与 `resolveLayoutGroup` 均经 `src/index.ts` 对外导出供采集侧复用。
 * - 下游：依赖 `src/dom/dom.ts`（`visible`）和 `src/types.ts`（`LayoutGroup`）。
 */

import { visible } from '../dom/dom.js'
import type { LayoutGroup } from '../types.js'

/**
 * 判断两个像素坐标或尺寸是否可视为对齐/相等。
 * 容忍 `<= 2px` 误差，用于吸收浏览器缩放与亚像素取整造成的微小偏差。
 */
const close = (a: number, b: number) => Math.abs(a - b) <= 2

/**
 * 判断相邻卡片（或网格与锚点）之间的间距是否足够紧凑。
 * - 下界 `-1`：允许最多 1px 的边框重叠或亚像素负间距；
 * - 上界 `min(size * 0.45, 64)`：间距不得超过单个卡片对应维度尺寸的 45% 且不超过 64px，
 *   避免把视觉上相隔很远的两组独立模块误拼成同一网格。
 */
const compact = (gap: number, size: number) => gap >= -1 && gap <= Math.min(size * 0.45, 64)

/** 参与几何扫描的容器直接子元素上限，避免对超大型扁平容器逐个触发同步布局回流 */
const maxChildren = 240

/** 参与网格几何组装的单个卡片快照 */
type Tile = { el: Element; rect: DOMRect }

/**
 * 将一组卡片矩形按视觉行列聚类并严格验证其构成一个等宽、齐平、紧凑的完整矩形网格。
 *
 * 约束条件：
 * - 总卡片数 1 ~ 36，行列数均 `<= 6`，且每一行列数相同（无缺角）；
 * - 单张卡片尺寸至少 `48px × 36px`（排除微小装饰块、分隔线或角标）；
 * - 所有卡片等宽、同列左对齐、同行顶/底对齐（±2px），相邻行列间距均满足 `compact`。
 *
 * @param tiles 候选卡片元素及其视口边界矩形
 * @returns 验证通过时返回 `{ rows, columns, bounds, nodes }`（`nodes` 按行优先排序）；否则返回 `undefined`
 */
function rectangle(tiles: Tile[]) {
  if (!tiles.length || tiles.length > 36) return
  tiles.sort((a, b) => a.rect.top - b.rect.top)
  // 按顶边坐标（±2px）将卡片依次聚类为视觉行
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
    // 每行必须列数相等，拒绝不完整的阶梯形或残缺网格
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
      // 校验同行的列间距与同列的行间距均处于紧凑范围内
      if (j && !compact(rect.left - line[j - 1].rect.right, rect.width)) return
      if (i && !compact(rect.top - lines[i - 1][j].rect.bottom, rect.height)) return
    }
  }
  const { left, top } = lines[0][0].rect
  const { right, bottom } = lines[rows - 1][columns - 1].rect
  const bounds = { left, top, right, bottom, width: right - left, height: bottom - top }
  return { rows, columns, bounds, nodes: lines.flat().map((t) => t.el) }
}

/**
 * 判断两个矩形是否存在严格内部相交（各边内缩 1px，避免仅贴边接触被误判为侵入重叠）。
 */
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

/**
 * 计算并校验一组同父级元素是否构成无外来兄弟元素侵占的完整矩形区域。
 *
 * 典型用途：在多选若干卡片时，若用户跳选了左右两张而排除了中间卡片（如第 1 列和第 3 列），
 * 中间兄弟会侵入两者构成的包围盒，本函数会返回 `undefined`，提示上层保留独立卡位而非合并为单一矩形。
 *
 * @param nodes 待校验的元素列表
 * @returns 若构成独立且无侵占的矩形网格，返回其整体包围盒；否则返回 `undefined`
 */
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
  // 检查同一父容器内是否存在不属于 `nodes` 的兄弟节点落入该包围盒内部
  const members = new Set(nodes)
  for (const sibling of parent.children) {
    if (!members.has(sibling) && intersects(sibling.getBoundingClientRect(), grid.bounds)) return
  }
  return grid.bounds
}

/**
 * 从参照锚点元素出发，识别其指定一侧（左/右）且处于同一高度区间内的相邻矩形卡片网格。
 *
 * 设计特点：
 * 采集与生效共用同一套几何判定；仅扫描与锚点共享同一父容器、落在锚点同一高度带内的直接兄弟元素，
 * 不依赖卡片标题文案、DOM 源码顺序或页面绝对坐标。因此内容轮换后依然稳定命中，发生折行或布局错乱则立即失效。
 *
 * @param anchor 参照锚点元素（例如左侧轮播大图）
 * @param side 目标网格位于锚点的哪一侧（`'left'` 或 `'right'`）
 * @returns 合法的至少 2×2 紧邻网格结构；不符合几何条件时返回 `undefined`
 */
export function adjacentGrid(anchor: Element, side: LayoutGroup['side']) {
  const parent = anchor.parentElement
  if (!parent || parent.childElementCount > maxChildren || !visible(anchor)) return
  const source = anchor.getBoundingClientRect()
  // 构造以锚点上下边为界、向指定一侧无限延伸的水平扫描带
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
    // 高度带内任何相交兄弟若上下越出锚点高度（±2px）或不可见，说明该侧并非整洁的齐平网格，直接放弃
    if (rect.top < source.top - 2 || rect.bottom > source.bottom + 2 || !visible(el)) return
    tiles.push({ el, rect })
    if (tiles.length > 36) return
  }
  const grid = rectangle(tiles)
  // 至少为 2×2 网格，避免把单行导航或单列按钮误识别为相邻卡片矩阵
  if (!grid || grid.rows < 2 || grid.columns < 2) return
  const { bounds } = grid
  const gap = side === 'right' ? bounds.left - source.right : source.left - bounds.right
  // 网格整体上下边缘须与锚点齐平（±2px），且与锚点之间的水平间隙须紧凑
  if (
    !close(bounds.top, source.top) ||
    !close(bounds.bottom, source.bottom) ||
    !compact(gap, tiles[0].rect.width)
  )
    return
  return grid
}

/**
 * 计算 `LayoutGroup` 配置期望选中的目标卡位总数。
 *
 * @param layout 布局组配置
 * @returns 期望命中的卡片数量
 */
export function layoutSize(layout: LayoutGroup) {
  return (
    layout.cells?.length ?? (layout.row ? 1 : layout.rows) * (layout.column ? 1 : layout.columns)
  )
}

/**
 * 在业务区域容器内解析 `LayoutGroup`，返回按行优先顺序排列的目标卡位元素数组。
 *
 * 校验链路：
 * 1. 容器直接子元素数不超限且恰好存在 1 个匹配 `layout.anchorCss` 的直接子元素；
 * 2. 通过 `adjacentGrid` 识别该锚点指定一侧的紧凑网格，且实际行列数与配置完全一致；
 * 3. 若配置了 `cells`，精准筛选对应的 `(row, column)` 卡位；否则按可选的 `row`/`column` 过滤整行/整列/全网格。
 *
 * @param parent 业务区域容器元素
 * @param layout 布局组配置
 * @returns 命中的卡位元素数组；若锚点缺失/不唯一或网格几何已发生变化，返回 `undefined`
 */
export function resolveLayoutGroup(parent: Element, layout: LayoutGroup) {
  if (parent.childElementCount > maxChildren) return
  const anchors = Array.from(parent.children).filter((el) => el.matches(layout.anchorCss))
  if (anchors.length !== 1) return
  const grid = adjacentGrid(anchors[0], layout.side)
  if (!grid || grid.rows !== layout.rows || grid.columns !== layout.columns) return
  if (layout.cells) {
    // 将 1 基 `(row, column)` 转为行优先 0 基线性索引，保持输出顺序与视觉网格一致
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
