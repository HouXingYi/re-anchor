/**
 * @file 大图旁视觉矩形卡片组（`layoutGroup`）的发现、点选卡位定位、层级切换、间隙选中与多格合并器。
 *
 * 上下游位置：
 * - 上游：由 `locator/structure.ts`（发现整块与按行列拆分的卡片组）、`picker/picker.ts`（手动点选封面/标题/卡片间隙与切层）、
 *   `discovery/discovery.ts`（校验已选卡片组存活）和 `discovery/resolve-groups.ts`（合并多格编号与“前 N 张”校验）调用。
 * - 下游：依赖 `@re-anchor/matcher` 的 `adjacentGrid` 与 `resolveLayoutGroup` 执行纯几何视觉网格定位，
 *   确保“换一换”刷新卡片内容后仍稳定锁定原卡位，并在布局改列、缺项、插入敏感控件或局部已被屏蔽时拒绝误扩大。
 */
import {
  adjacentGrid,
  matchesFeature,
  resolveLayoutGroup,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass, stableId } from '../locator/anchors'
import { customControl, interactive, isPageSurface, isSensitive } from './controls'
import { headingSelector } from './headings'
import { protectedControls } from './regions'
import { agrees, type Candidate } from '../locator/strategies'
import type { DiscoveredElement } from '../protocol/wire'

/** `@re-anchor/matcher` 识别出的大图相邻矩形视觉网格类型。 */
type Grid = NonNullable<ReturnType<typeof adjacentGrid>>

/** 表示一个已核验的卡片组（整块、单行、单列、单格或自定义多格组合）及其对应的真实 DOM 弱引用。 */
export type CardGroup = {
  /** 携带 `target.layoutGroup` 的完整规则指纹（预览与长期屏蔽共用同一份指纹）。 */
  fingerprint: FingerprintV1
  /** 作为几何锚点的大图（轮播/主推位）元素弱引用。 */
  source: WeakRef<Element>
  /** 本次识别时按视觉行列顺序对应的具体卡片节点弱引用列表，用于防替换核对。 */
  cards: WeakRef<Element>[]
}

/**
 * 校验单张卡片是否允许纳入可选或可合并范围：
 * 必须非敏感、非整页表面、自身及全部后代均未被屏蔽、不含受保护敏感输入，且自身或内部含有效交互控件。
 *
 * @param el 候选卡片元素
 * @param blocked 屏蔽状态判断谓词
 * @returns 该卡片是否允许被采选
 */
function available(el: Element, blocked: (el: Element) => boolean) {
  if (
    isSensitive(el) ||
    isPageSurface(el) ||
    blocked(el) ||
    matchesFeature(el, protectedControls, el)
  )
    return false
  const controls = Array.from(el.querySelectorAll(interactive))
  return (
    (el.matches(interactive) || controls.length > 0) &&
    !controls.some(isSensitive) &&
    !Array.from(el.querySelectorAll('*')).some(blocked)
  )
}

/** 构造单张卡片或锚点元素的 `tag` / `tag.class` 选择器。 */
function selector(el: Element) {
  const tag = CSS.escape(el.localName)
  const cls = simpleClass(el)
  return cls ? tag + '.' + CSS.escape(cls) : tag
}

/**
 * 为已核验的大图相邻视觉网格构造整块 `DiscoveredElement` 描述与 `CardGroup` 指纹对象。
 * 同一视觉网格内允许混有普通推荐卡与推广卡（用 `:is(...)` 合并其直接子标签/类名），
 * 仅依赖“大图锚点 + 方向 + 行列结构”定位，绝不依赖卡片标题或内容链接。
 *
 * @param source 大图锚点元素
 * @param side 卡片组位于大图的左侧或右侧
 * @param grid `adjacentGrid` 返回的视觉网格结构
 * @param id 临时候选 ID
 * @returns 整块发现条目与 `CardGroup`；若父容器或锚点无法唯一稳定定位则返回 `undefined`
 */
function describe(source: Element, side: 'left' | 'right', grid: Grid, id: string) {
  const parent = source.parentElement!
  const { rows, columns, nodes, bounds } = grid
  const anchorCss = stableId(source.id) ? '#' + CSS.escape(source.id) : selector(source)
  if (Array.from(parent.children).filter((el) => el.matches(anchorCss)).length !== 1) return
  let css: string
  let roots: FingerprintV1['scope']['roots']
  try {
    css = anchor(parent)
    roots = shadowPath(parent)
  } catch {
    return
  }
  // 同一行可能混有推广位，按整组的位置核对，不依赖卡片标题、数量顺序或链接。
  const types = [...new Set(nodes.map(selector))]
  const card = types.length === 1 ? types[0] : ':is(' + types.join(',') + ')'
  const direction = side === 'right' ? '右' : '左'
  const name = '大图' + direction + '侧的 ' + nodes.length + ' 张卡片'
  const context =
    '组合区域 · 大图' +
    direction +
    '侧 · ' +
    rows +
    ' 行 × ' +
    columns +
    ' 列 · 共 ' +
    nodes.length +
    ' 个卡位，含区内推广位（如有），不含大图和下方内容'
  const item: DiscoveredElement = {
    id,
    kind: 'region',
    role: 'group',
    name,
    context,
    region: '',
    rect: {
      x: Math.round(bounds.left),
      y: Math.round(bounds.top),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    },
  }
  const fingerprint: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: name,
    mode: 'many',
    scope: { origin: location.origin, pathPrefix: location.pathname, roots },
    region: { css, cardinality: 'one' },
    target: {
      cardinality: 'many',
      layoutGroup: { anchorCss, side, rows, columns },
      css: [css + ' > ' + card],
      must: [
        { kind: 'visible', equals: true },
        {
          kind: 'any',
          conditions: [
            { kind: 'self', css: interactive },
            { kind: 'descendant', css: interactive },
          ],
        },
        { kind: 'not', condition: protectedControls },
      ],
      signals: [],
      exclude: [],
    },
    verify: { ready: 'regionVisible', coverage: 'target', empty: 'reject' },
  }
  const group: CardGroup = {
    fingerprint,
    source: new WeakRef(source),
    cards: nodes.map((el) => new WeakRef(el)),
  }
  return { item, group }
}

/**
 * 从整块视觉网格按 1-based 视觉行号和/或列号切出子卡片组（整行、整列或单格），
 * 保留本次识别出的真实节点弱引用以供首次核验。
 *
 * @param grid 完整视觉网格
 * @param parent 整块卡片组
 * @param row 可选的 1-based 视觉行号
 * @param column 可选的 1-based 视觉列号
 * @returns 子组对应的真实节点数组、位置文案、中文名称与新 `CardGroup`
 */
// 行列来自视觉网格。子规则保留本次识别出的真实节点，用于核对首次命中。
function subGroup(grid: Grid, parent: CardGroup, row?: number, column?: number) {
  const { columns, nodes } = grid
  const fp = parent.fingerprint
  const layout = fp.target.layoutGroup!
  const cards = nodes.filter(
    (_, i) =>
      (!row || Math.floor(i / columns) + 1 === row) && (!column || (i % columns) + 1 === column),
  )
  const position = (row ? '第' + row + '行' : '') + (column ? '第' + column + '列' : '')
  const name =
    '大图' +
    (layout.side === 'right' ? '右' : '左') +
    '侧' +
    position +
    (cards.length === 1 ? '的卡片' : '整' + (row ? '行' : '列'))
  const layoutGroup = { ...layout, ...(row && { row }), ...(column && { column }) }
  const fingerprint = { ...fp, intent: name, target: { ...fp.target, layoutGroup } }
  const group = { fingerprint, source: parent.source, cards: cards.map((el) => new WeakRef(el)) }
  return { cards, position, name, group }
}

/**
 * 枚举网格下全部合法的“整行 / 单格 / 整列”子选项；只要某个范围包含任一受保护或已屏蔽卡片即整项跳过，
 * 避免向用户/AI 暴露覆盖已屏蔽项的组合。
 *
 * @param grid 视觉网格
 * @param parent 整块发现项
 * @param group 整块 `CardGroup`
 * @param eligible 本轮通过 `available` 校验的卡片集合
 * @returns 合法的子选项数组
 */
function parts(
  grid: Grid,
  parent: DiscoveredElement,
  group: CardGroup,
  eligible: ReadonlySet<Element>,
) {
  const { rows, columns, nodes } = grid
  const options: { item: DiscoveredElement; group: CardGroup }[] = []
  function part(row?: number, column?: number) {
    const sub = subGroup(grid, group, row, column)
    const { cards, position, name } = sub
    if (!cards.every((el) => eligible.has(el))) return
    const first = cards[0].getBoundingClientRect()
    const last = cards[cards.length - 1].getBoundingClientRect()
    const item = {
      ...parent,
      id: parent.id + 'p' + options.length,
      // 仅当整块本身也被收入结果时才设置 parentId，避免产生悬空父编号
      ...(eligible.size === nodes.length && { parentId: parent.id }),
      name,
      context: '按位置 · ' + position + ' · ' + cards.length + ' 个完整卡位，含封面和标题',
      rect: {
        x: Math.round(first.left),
        y: Math.round(first.top),
        width: Math.round(last.right - first.left),
        height: Math.round(last.bottom - first.top),
      },
    }
    options.push({ item, group: sub.group })
  }
  for (let row = 1; row <= rows; row++) {
    part(row)
    for (let column = 1; column <= columns; column++) part(row, column)
  }
  for (let column = 1; column <= columns; column++) part(undefined, column)
  return options
}

/**
 * 惰性生成器：在给定的候选父容器集合中扫描符合几何特征的大图锚点及其左/右侧相邻视觉网格。
 * 启发式预算与阈值：
 * - 总子元素探测预算 `800`，避免超长列表拖慢发现；
 * - 容器子元素数须在 `5..240`、尺寸至少 `220×100px` 且位于视口垂直范围内；
 * - 大图锚点宽度须占父容器的 `21% ~ 75%`、高度至少 `100px` 且内含可见视觉媒体。
 *
 * @param parents 候选网格父容器集合
 */
function* cardGrids(parents: Iterable<Element>) {
  let budget = 800
  for (const parent of parents) {
    const view = parent.ownerDocument.defaultView
    if (!view || parent.childElementCount < 5 || parent.childElementCount > 240) continue
    const outer = parent.getBoundingClientRect()
    if (
      outer.width < 220 ||
      outer.height < 100 ||
      outer.bottom < 0 ||
      outer.top >= view.innerHeight
    )
      continue
    for (const source of parent.children) {
      if (--budget < 0) return
      const box = source.getBoundingClientRect()
      if (
        box.width < outer.width * 0.21 ||
        box.width > outer.width * 0.75 ||
        box.height < 100 ||
        box.bottom < 0 ||
        box.top >= view.innerHeight ||
        !source.querySelector('img,picture,video,[role=img]') ||
        !visible(source)
      )
        continue
      for (const side of ['right', 'left'] as const) {
        const grid = adjacentGrid(source, side)
        if (grid) yield { source, side, grid }
      }
    }
  }
}

/**
 * 发现候选父容器中的所有大图相邻卡片组及其按行/列/单格拆分的子选项（总量上限 48/50 条）。
 * 注意：即使某格已被屏蔽或敏感，仍保持完整网格槽位编号不变，仅在对外提供的选项中剔除涉及该格的范围。
 *
 * @param parents 候选网格父容器集合（通常来自 `locator/structure.ts` 汇总的控件祖先）
 * @param blocked 屏蔽状态判断谓词
 * @returns 候选 ID 到 `CardGroup` 的映射表与对应的发现条目列表
 */
export function cardGroups(parents: Iterable<Element>, blocked: (el: Element) => boolean) {
  const groups = new Map<string, CardGroup>()
  const items: DiscoveredElement[] = []
  for (const { source, side, grid } of cardGrids(parents)) {
    if (items.length >= 48) break
    // 资格检查仅用于限制对外提供的可选范围；网格内所有成员必须保留在原始槽位中以防行列号漂移。
    const eligible = new Set(grid.nodes.filter((el) => available(el, blocked)))
    if (!eligible.size) continue
    const result = describe(source, side, grid, 'g' + items.length)
    if (!result) continue
    if (eligible.size === grid.nodes.length) {
      groups.set(result.item.id, result.group)
      items.push(result.item)
    }
    const options = parts(grid, result.item, result.group, eligible)
    if (items.length + options.length <= 50) {
      for (const option of options) {
        groups.set(option.item.id, option.group)
        items.push(option.item)
      }
    }
  }
  return { groups, items }
}

/**
 * 判断点击的叶子节点是否落在卡片主体表面（卡片背景、封面图链接或标题链接）上；
 * 卡片内部的独立按钮（如“更多操作”“收藏”）或窄辅助链接返回 `false`，保持各自独立选中而非自动抬升为整卡。
 *
 * @param card 所属卡片元素
 * @param leaf 点击命中的叶子元素
 * @returns 本次点击是否代表选择整张卡片
 */
function isCardSurface(card: Element, leaf: Element) {
  const control = leaf.closest(interactive) ?? leaf.closest(customControl)
  if (card === leaf || !control || control === card) return true
  if (!card.contains(control) || !control.matches('a[href],[role=link]')) return false
  const title = control.closest(headingSelector + ',[class*="title" i]')
  if (title && title !== card && card.contains(title)) return true
  const box = control.getBoundingClientRect()
  // 封面链接需至少占据卡片一半宽度且高度 >= 36px 并包含媒体元素，排除小型角标链接
  return (
    box.width >= card.getBoundingClientRect().width / 2 &&
    box.height >= 36 &&
    !!control.querySelector('img,picture,video,[role=img]')
  )
}

/**
 * 手动点选时沿点击节点的祖先（`exact=true` 查 1 层，否则最多 8 层）快速反查其是否属于某个唯一大图相邻卡位，
 * 不做全页扫描；若出现重叠歧义网格则返回 `undefined`。
 *
 * @param leaf 点击或悬停的叶子元素
 * @param blocked 屏蔽状态判断谓词
 * @param exact 是否仅把 `leaf` 本身作为卡片根节点进行精确匹配
 * @returns 命中的卡片元素与对应单格 `CardGroup`；非卡位表面则返回 `undefined`
 */
// 手动点选只探索点击节点的祖先，不做全页候选发现。独立按钮和辅助链接保留原层级。
export function findCardSlot(leaf: Element, blocked: (el: Element) => boolean, exact = false) {
  const parents: Element[] = []
  for (
    let parent = leaf.parentElement;
    parent && !parent.matches('html,body') && parents.length < (exact ? 1 : 8);
    parent = parent.parentElement
  ) {
    parents.push(parent)
  }
  let slot: { card: Element; group: CardGroup } | undefined
  for (const { source, side, grid } of cardGrids(parents)) {
    const index = grid.nodes.findIndex((el) => (exact ? el === leaf : el.contains(leaf)))
    if (index < 0) continue
    const card = grid.nodes[index]
    if (!isCardSurface(card, leaf) || !available(card, blocked)) continue
    const result = describe(source, side, grid, 'card')
    if (!result) continue
    if (slot) return
    const row = Math.floor(index / grid.columns) + 1
    const column = (index % grid.columns) + 1
    slot = { card, group: subGroup(grid, result.group, row, column).group }
  }
  return slot
}

/**
 * 校验一组节点（如同一张卡片里的封面链接与标题链接）是否全部归属于同一个已验证且可用的单格卡位，
 * 供 `expandCardGroup` 在“围绕当前封面扩大为整卡”时使用。
 *
 * @param nodes 待校验的一组节点
 * @param blocked 屏蔽状态判断谓词
 * @returns 共享的唯一卡位；任一节点越界、不可见、敏感或不属于卡片表面则返回 `undefined`
 */
export function sharedCardSlot(nodes: Element[], blocked: (el: Element) => boolean) {
  const [anchor] = nodes
  if (!anchor) return
  const slot = findCardSlot(anchor, blocked)
  if (
    slot &&
    nodes.every(
      (node) =>
        slot.card.contains(node) &&
        visible(node) &&
        !isSensitive(node) &&
        !blocked(node) &&
        isCardSurface(slot.card, node),
    )
  )
    return slot
}

/**
 * 重新解析并核对某个 `CardGroup` 对应的实时卡片节点列表：
 * 确认锚点与容器仍匹配、网格仍能解析出同等数量的节点，且每个位置上的真实节点均与采集时一致且仍可用。
 * 若 AI 等待期间页面替换了对应卡片节点，此检查立即失败以防沿用过期编号。
 *
 * @param group 缓存的卡片组对象
 * @param blocked 屏蔽状态判断谓词
 * @returns 验证通过的当前卡片节点数组；失效则返回 `undefined`
 */
export function currentCards(group: CardGroup, blocked: (el: Element) => boolean) {
  const source = group.source.deref()
  const parent = source?.parentElement
  const { region, target } = group.fingerprint
  if (
    !source ||
    !parent ||
    !parent.matches(region!.css) ||
    !source.matches(target.layoutGroup!.anchorCss)
  )
    return
  const nodes = resolveLayoutGroup(parent, target.layoutGroup!)
  if (
    nodes?.length === group.cards.length &&
    nodes.every((node, i) => node === group.cards[i].deref() && available(node, blocked))
  )
    return nodes
}

/**
 * 为“选择层级”生成从当前卡位向外扩展的安全范围列表（依次追加同行、同列、整块），
 * 自动过滤掉包含敏感控件或已屏蔽卡片的范围。
 *
 * @param group 当前激活的卡片组
 * @param blocked 屏蔽状态判断谓词
 * @returns 按范围从小到大排列的可用 `CardGroup` 列表（首项恒为传入的 `group`）
 */
// 从卡片、行或列向外选择时，只提供包含本次目标、且没有受保护成员的范围。
export function cardLayers(group: CardGroup, blocked: (el: Element) => boolean) {
  const layers = [group]
  const source = group.source.deref()
  const layout = group.fingerprint.target.layoutGroup!
  const { side, row, column, cells } = layout
  if (!source || (!row && !column && !cells)) return layers
  const grid = adjacentGrid(source, side)
  if (!grid) return layers
  const whole = describe(source, side, grid, 'grid')?.group
  if (!whole) return layers
  const eligible = new Set(grid.nodes.filter((node) => available(node, blocked)))
  if (row && column) {
    const line = subGroup(grid, whole, row)
    const col = subGroup(grid, whole, undefined, column)
    for (const part of [line, col])
      if (part.cards.every((card) => eligible.has(card))) layers.push(part.group)
  }
  if (eligible.size === grid.nodes.length) layers.push(whole)
  return layers
}

/**
 * 检测鼠标指针或点击是否准确落在网格容器的“卡片间隙”上（事件目标为容器自身，落在网格总外框内但未落在任何单卡内）：
 * - 命中且整块所有卡片均可用时返回整块 `{ group, nodes }`；
 * - 若落在存在已屏蔽卡片或重叠歧义的间隙上，显式返回 `null`（提示调用方阻断而不退回普通区域采集）；
 * - 未命中网格间隙返回 `undefined`。
 *
 * @param parent 鼠标事件直接命中的容器元素
 * @param point 原生鼠标事件（提供 `clientX`/`clientY`）
 * @param blocked 屏蔽状态判断谓词
 * @returns 命中的整块卡片组、`null`（显式拒绝扩大）或 `undefined`（非间隙）
 */
// 只接受落在已核实网格间隙中的真实容器事件。不能穿透卡片、弹窗或其他控件。
export function cardGap(parent: Element, point: MouseEvent, blocked: (el: Element) => boolean) {
  if (
    parent.childElementCount < 5 ||
    parent.matches('html,body,' + interactive + ',' + customControl) ||
    parent.closest('[inert],dialog,[role=dialog],[aria-modal=true]') ||
    blocked(parent) ||
    isSensitive(parent)
  )
    return
  const contains = (box: { left: number; top: number; right: number; bottom: number }) =>
    point.clientX >= box.left &&
    point.clientX < box.right &&
    point.clientY >= box.top &&
    point.clientY < box.bottom
  let matched: { group: CardGroup; nodes: Element[] } | undefined
  for (const { source, side, grid } of cardGrids([parent])) {
    if (!contains(grid.bounds)) continue
    if (
      matched ||
      grid.nodes.some((el) => contains(el.getBoundingClientRect()) || !available(el, blocked))
    )
      return null
    const result = describe(source, side, grid, 'grid')
    if (!result) return null
    matched = { group: result.group, nodes: grid.nodes }
  }
  return matched
}

/**
 * 将同一视觉网格内的多个卡位编号（可混合整行、整列与单格）求并集合并为一条规范的 `CardGroup` 规则：
 * - 并集覆盖全网格时自动归一为整块规则；
 * - 并集恰为单格、整行或整列时归一为对应的 `row`/`column` 规则；
 * - 其余任意子集写入 `layoutGroup.cells` 坐标数组；
 * - 来自不同大图锚点或不同方向时直接抛 `UNVERIFIED` 拒绝合并。
 *
 * @param groups 同一次解析分组中包含的全部 `CardGroup`
 * @param name 合并后的规则显示名称
 * @param blocked 屏蔽状态判断谓词
 * @returns 合并归一后的单条 `CardGroup`
 */
export function combineCards(
  groups: CardGroup[],
  name: string,
  blocked: (node: Element) => boolean,
): CardGroup {
  const first = groups[0]
  if (groups.length === 1) return first
  const source = first.source.deref()
  const layout = first.fingerprint.target.layoutGroup!
  const grid = source && adjacentGrid(source, layout.side)
  if (!source || !grid) throw Error('STALE_ELEMENT')
  const chosen = new Set<Element>()
  for (const group of groups) {
    const nodes = currentCards(group, blocked)
    if (!nodes) throw Error('STALE_ELEMENT')
    if (
      group.source.deref() !== source ||
      group.fingerprint.target.layoutGroup!.side !== layout.side
    )
      throw Error('UNVERIFIED')
    for (const node of nodes) chosen.add(node)
  }
  const parent = describe(source, layout.side, grid, 'grid')?.group
  if (!parent) throw Error('UNVERIFIED')
  const cells = grid.nodes.flatMap((node, index) =>
    chosen.has(node)
      ? [
          {
            row: Math.floor(index / grid.columns) + 1,
            column: (index % grid.columns) + 1,
          },
        ]
      : [],
  )
  if (!cells.length || cells.length !== chosen.size) throw Error('UNVERIFIED')
  if (cells.length === grid.nodes.length) return parent
  const { row, column } = cells[0]
  if (cells.length === 1) return subGroup(grid, parent, row, column).group
  if (cells.length === grid.columns && cells.every((cell) => cell.row === row))
    return subGroup(grid, parent, row).group
  if (cells.length === grid.rows && cells.every((cell) => cell.column === column))
    return subGroup(grid, parent, undefined, column).group
  const fp = parent.fingerprint
  fp.target.layoutGroup!.cells = cells
  fp.intent = name
  return { ...parent, cards: parent.cards.filter((_, i) => chosen.has(grid.nodes[i])) }
}

/**
 * 严格核对某个 `CardGroup` 是否恰好等于当前视觉网格按画面从上到下、从左到右排列的前 `count` 个卡位，
 * 拒绝把整块或等量的后几格冒充“前 N 张”。
 *
 * @param group 已合并的卡片组
 * @param count 用户明确指定的前缀数量 N
 * @returns 是否精确等于视觉网格的前 N 个卡位
 */
// 拒绝把整块或等量的后几格冒充“前 N 张”。以画面行列顺序检查真实节点。
export function firstCards(group: CardGroup, count: number) {
  const source = group.source.deref()
  const layout = group.fingerprint.target.layoutGroup!
  const grid = source && adjacentGrid(source, layout.side)
  return (
    !!grid &&
    count > 0 &&
    group.cards.length === count &&
    group.cards.every((node, index) => node.deref() === grid.nodes[index])
  )
}

/**
 * 对已构建的 `CardGroup` 执行实时节点核对与 `@re-anchor/matcher` 全量匹配一致性验证（`agrees`），
 * 验证通过后产出统一格式的采集结果对象。
 *
 * @param group 待验证的卡片组
 * @param name 规则显示名称/意图
 * @param adapter 本地 DOM 匹配适配器
 * @param blocked 屏蔽状态判断谓词
 * @returns 包含 `fingerprint`、`candidates` 和 `summary` 的核验结果
 */
export function captureCards(
  group: CardGroup,
  name: string,
  adapter: LocalRootAdapter,
  blocked: (node: Element) => boolean,
) {
  const nodes = currentCards(group, blocked)
  if (!nodes) throw Error('STALE_ELEMENT')
  const fp = group.fingerprint
  const fingerprint = { ...fp, intent: name }
  const layout = fingerprint.target.layoutGroup!
  const fixedSlot = layout.row !== undefined && layout.column !== undefined
  const candidate: Candidate = {
    name: fixedSlot ? '固定卡位' : layout.cells ? '指定卡位' : '组合区域',
    count: nodes.length,
    fingerprint,
    explanation: fixedSlot
      ? '换一换后仍屏蔽这里。布局改变时重新核验卡位。'
      : '按大图与相邻卡片的位置屏蔽所选卡位。布局或数量不符时不屏蔽。',
  }
  if (!agrees(candidate, adapter, new Set(nodes))) throw Error('UNVERIFIED')
  return {
    name,
    intent: name,
    fingerprint,
    candidates: [candidate],
    summary: fixedSlot ? '已核对整张卡片。' : '已核对 ' + nodes.length + ' 个卡位。',
  }
}
