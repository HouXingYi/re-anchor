import {
  adjacentGrid,
  matchesFeature,
  resolveLayoutGroup,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass, stableId } from './anchors'
import { customControl, interactive, isPageSurface, isSensitive } from './controls'
import { headingSelector } from './headings'
import { protectedControls } from './regions'
import { agrees, type Candidate } from './strategies'
import type { DiscoveredElement } from './wire'

type Grid = NonNullable<ReturnType<typeof adjacentGrid>>
export type CardGroup = {
  fingerprint: FingerprintV1
  source: WeakRef<Element>
  cards: WeakRef<Element>[]
}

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

function selector(el: Element) {
  const tag = CSS.escape(el.localName)
  const cls = simpleClass(el)
  return cls ? tag + '.' + CSS.escape(cls) : tag
}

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

export function cardGroups(parents: Iterable<Element>, blocked: (el: Element) => boolean) {
  const groups = new Map<string, CardGroup>()
  const items: DiscoveredElement[] = []
  for (const { source, side, grid } of cardGrids(parents)) {
    if (items.length >= 48) break
    // Eligibility only limits offered scopes. Keep all grid members in their original slots.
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

function isCardSurface(card: Element, leaf: Element) {
  const control = leaf.closest(interactive) ?? leaf.closest(customControl)
  if (card === leaf || !control || control === card) return true
  if (!card.contains(control) || !control.matches('a[href],[role=link]')) return false
  const title = control.closest(headingSelector + ',[class*="title" i]')
  if (title && title !== card && card.contains(title)) return true
  const box = control.getBoundingClientRect()
  return (
    box.width >= card.getBoundingClientRect().width / 2 &&
    box.height >= 36 &&
    !!control.querySelector('img,picture,video,[role=img]')
  )
}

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

/** 一组编号可以同时指向行、列和单格。求并集时必须仍属于同一块真实网格。 */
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
