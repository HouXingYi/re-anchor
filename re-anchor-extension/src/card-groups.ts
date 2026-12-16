import {
  adjacentGrid,
  matchesFeature,
  resolveLayoutGroup,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { anchor, shadowPath, simpleClass, stableId } from './anchors'
import { interactive, isPageSurface, isSensitive } from './controls'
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
  return (
    !isSensitive(el) &&
    !isPageSurface(el) &&
    !blocked(el) &&
    !matchesFeature(el, protectedControls, el) &&
    (el.matches(interactive) || !!el.querySelector(interactive)) &&
    !Array.from(el.querySelectorAll(interactive)).some(
      (child) => isSensitive(child) || blocked(child),
    )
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
  try {
    css = anchor(parent)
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
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(parent) },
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

// 每个选项只引用该次发现的真实卡片。位置从画面左上角开始，绝不使用数据返回顺序。
function parts(grid: Grid, parent: DiscoveredElement, group: CardGroup) {
  const { rows, columns, nodes } = grid
  const fp = group.fingerprint
  const layout = fp.target.layoutGroup!
  const options: { item: DiscoveredElement; group: CardGroup }[] = []
  function part(row?: number, column?: number) {
    const cards = nodes.filter(
      (_, i) =>
        (!row || Math.floor(i / columns) + 1 === row) && (!column || (i % columns) + 1 === column),
    )
    const first = cards[0].getBoundingClientRect()
    const last = cards[cards.length - 1].getBoundingClientRect()
    const position = (row ? '第' + row + '行' : '') + (column ? '第' + column + '列' : '')
    const name =
      '大图' +
      (layout.side === 'right' ? '右' : '左') +
      '侧' +
      position +
      (cards.length === 1 ? '的卡片' : '整' + (row ? '行' : '列'))
    const item = {
      ...parent,
      id: parent.id + 'p' + options.length,
      parentId: parent.id,
      name,
      context: '按位置 · ' + position + ' · ' + cards.length + ' 个完整卡位，含封面和标题',
      rect: {
        x: Math.round(first.left),
        y: Math.round(first.top),
        width: Math.round(last.right - first.left),
        height: Math.round(last.bottom - first.top),
      },
    }
    const layoutGroup = { ...layout, ...(row && { row }), ...(column && { column }) }
    const fingerprint = { ...fp, intent: name, target: { ...fp.target, layoutGroup } }
    options.push({
      item,
      group: { fingerprint, source: group.source, cards: cards.map((el) => new WeakRef(el)) },
    })
  }
  for (let row = 1; row <= rows; row++) {
    part(row)
    for (let column = 1; column <= columns; column++) part(row, column)
  }
  for (let column = 1; column <= columns; column++) part(undefined, column)
  return options
}

// 仅在主动发现候选时执行。大图与卡片没有独立的共同父级，单独登记组合编号，
// 绝不把整个网格或第一张卡片冒充成目标节点。
export function cardGroups(parents: Iterable<Element>, blocked: (el: Element) => boolean) {
  const groups = new Map<string, CardGroup>()
  const items: DiscoveredElement[] = []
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
      if (--budget < 0 || items.length >= 48) return { groups, items }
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
        if (!grid || !grid.nodes.every((el) => available(el, blocked))) continue
        const result = describe(source, side, grid, 'g' + items.length)
        if (!result) continue
        groups.set(result.item.id, result.group)
        items.push(result.item)
        if (items.length + grid.nodes.length + grid.rows + grid.columns <= 50) {
          for (const option of parts(grid, result.item, result.group)) {
            groups.set(option.item.id, option.group)
            items.push(option.item)
          }
        }
      }
    }
  }
  return { groups, items }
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
  if (nodes?.every((node, i) => node === group.cards[i].deref() && available(node, blocked)))
    return nodes
}

export function resolveCards(
  group: CardGroup,
  id: string,
  name: string,
  adapter: LocalRootAdapter,
  blocked: (node: Element) => boolean,
) {
  const nodes = currentCards(group, blocked)
  if (!nodes) throw Error('STALE_ELEMENT')
  const fp = group.fingerprint
  const fingerprint = { ...fp, intent: name }
  const candidate: Candidate = {
    name: '组合区域',
    count: nodes.length,
    fingerprint,
    explanation: '按大图与相邻卡片的位置整块屏蔽。布局或数量不符时不屏蔽。',
  }
  if (!agrees(candidate, adapter, new Set(nodes))) throw Error('UNVERIFIED')
  return {
    name,
    ids: [id],
    intent: name,
    fingerprint,
    candidates: [candidate],
    appearance: { kind: 'region' as const, css: fp.region!.css },
    summary: '已核对 ' + nodes.length + ' 个卡位，合并为一个区域。',
  }
}
