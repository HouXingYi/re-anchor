import { visible } from '@re-anchor/matcher'
import { customControl, interactive, isPageSurface, isSensitive } from './controls'
import { landmarkSelector, navigationSelector } from './landmarks'
import { cardGroups } from './card-groups'
import { isCarousel, regionLabel } from './regions'
import type { DiscoveredElement } from './wire'

type Bounds = DiscoveredElement['rect']
const controls = interactive + ',' + customControl

/** 只从已获准的控件向上查找。同一条分支上的多层包装不应各自变成候选。 */
type Cluster = {
  firstBranch: Element
  multipleBranches: boolean
  names: Set<string>
  options: number
  count: number
  minX: number
  minY: number
  maxX: number
  maxY: number
}

function collect(
  clusters: Map<Element, Cluster>,
  el: Element,
  entry: DiscoveredElement,
  explore: boolean,
) {
  const { x, y, width, height } = entry.rect
  const cx = x + width / 2,
    cy = y + height / 2
  const option = el.matches('[role=tab],[aria-selected],[aria-pressed]')
  let branch = el
  for (let depth = 0; branch.parentElement && depth < (explore ? 14 : 9); depth++) {
    const parent = branch.parentElement
    if (parent.matches('html,body')) break
    const group = clusters.get(parent) ?? {
      firstBranch: branch,
      multipleBranches: false,
      names: new Set<string>(),
      count: 0,
      options: 0,
      minX: cx,
      maxX: cx,
      minY: cy,
      maxY: cy,
    }
    if (branch !== group.firstBranch) group.multipleBranches = true
    group.count++
    if (option) group.options++
    if (group.names.size < 7) group.names.add((entry.name || entry.role).slice(0, 20))
    group.minX = Math.min(group.minX, cx)
    group.maxX = Math.max(group.maxX, cx)
    group.minY = Math.min(group.minY, cy)
    group.maxY = Math.max(group.maxY, cy)
    clusters.set(parent, group)
    branch = parent
  }
}

function position(rect: Bounds, view: Window) {
  const { x, y, width, height } = rect
  if (height >= width && height >= view.innerHeight * 0.3)
    return x + width / 2 < view.innerWidth / 2 ? '左侧' : '右侧'
  if (y >= -height / 2 && y <= Math.min(140, view.innerHeight * 0.2)) return '顶部'
  if (y >= view.innerHeight * 0.8 && y < view.innerHeight) return '底部'
  return '页面内'
}

function inferredArea(el: Element, group: Cluster, box: DOMRect, view: Window, explore: boolean) {
  if (!el.matches('div,ol,ul') && !el.localName.includes('-')) return false
  if (!group.multipleBranches || group.count < 2) return false
  if (
    box.bottom <= 0 ||
    box.top >= view.innerHeight ||
    box.right <= 0 ||
    box.left >= view.innerWidth
  )
    return false
  // 固定定位的页眉、侧栏可脱离共同父级。横向列表允许左右滚动，但控件必须落在同一行内。
  const across =
    box.height <= 140 &&
    box.width > 2 * box.height &&
    group.maxX - group.minX >= box.width * 0.25 &&
    group.minY >= box.top - 1 &&
    group.maxY <= box.bottom + 1 &&
    group.maxY - group.minY < box.height * 0.55
  const down =
    box.height > box.width &&
    group.maxY - group.minY >= box.height * 0.25 &&
    group.minX >= box.left - 1 &&
    group.maxX <= box.right + 1
  // 头像、文字与操作在同一张紧凑资料卡中，不能扩大到整条侧栏。
  if (
    box.width >= 200 &&
    box.width <= 540 &&
    box.height >= 64 &&
    box.height <= 180 &&
    group.count >= 3 &&
    group.minX <= box.left + box.width * 0.22 &&
    group.maxX >= box.left + box.width * 0.45 &&
    group.maxY - group.minY >= 12 &&
    el.querySelector('img,[role=img]')
  )
    return true
  if (
    across &&
    (group.options === group.count ||
      box.width >= Math.min(420, view.innerWidth * 0.5) ||
      (group.count >= 3 &&
        box.width >= 180 &&
        box.height <= 64 &&
        group.maxX - group.minX >= box.width * 0.5))
  )
    return true
  if (down && box.height >= view.innerHeight * 0.3 && box.width < view.innerWidth * 0.4) return true
  // 二次探索才提供小型工具组、紧邻控件的紧凑父级，避免常规采集挤占控件名额。
  return explore && (across || down) && box.width >= 64 && box.height >= 18
}

function priority(el: Element) {
  if (isCarousel(el)) return 4
  if (el.matches(navigationSelector)) return 3
  if (el.matches('header,footer,aside,[role=contentinfo],[role=complementary]')) return 2
  return el.matches(landmarkSelector) ? 1 : 0
}

function isOptionRow(el: Element, group: Cluster) {
  return el.matches('[role=tablist]') || (group.count >= 2 && group.options === group.count)
}

function removeShells(
  choices: Map<Element, Cluster>,
  clusters: Map<Element, Cluster>,
  omitted: Set<Element>,
) {
  // 等所有控件都已归组后再排除滚动口和夹杂广告的外层。相邻操作可能先于分类栏出现。
  for (const [el, group] of choices) {
    const tabs = isOptionRow(el, group)
    if (!tabs && !el.matches('[role=search]')) continue
    for (
      let parent = el.parentElement;
      parent && clusters.has(parent);
      parent = parent.parentElement
    ) {
      const outer = choices.get(parent)
      if (
        !outer ||
        (parent.matches(landmarkSelector) && !parent.matches('[role=tablist]')) ||
        regionLabel(parent)
      )
        continue
      if (tabs || outer.count === group.count) {
        choices.delete(parent)
        omitted.add(parent)
      }
    }
  }
}

export function addStructure(
  items: DiscoveredElement[],
  nodes: Map<string, Element>,
  blocked: (el: Element) => boolean,
  explore: boolean,
  describe: (el: Element, id: string) => DiscoveredElement,
) {
  const known = new Map<Element, DiscoveredElement>()
  const clusters = new Map<Element, Cluster>()
  for (const item of items) {
    const el = nodes.get(item.id)!
    known.set(el, item)
    if (
      el.matches(controls) &&
      !el.matches(landmarkSelector) &&
      !el.parentElement?.closest(interactive)
    )
      collect(clusters, el, item, explore)
  }
  const choices = new Map<Element, Cluster>()
  const boxes = new Map<string, Element>()
  const omitted = new Set<Element>()
  let extra = 0
  for (const [el, group] of clusters) {
    const view = el.ownerDocument.defaultView
    if (!view || el.matches(interactive) || el.closest('[inert]')) continue
    const explicit = el.matches(landmarkSelector)
    if (!explicit && (extra >= (explore ? 36 : 16) || (group.count < 2 && !isCarousel(el))))
      continue
    const box = el.getBoundingClientRect()
    if (!explicit && !inferredArea(el, group, box, view, explore)) {
      // 大图与带标题的内容模块并非工具栏。只检查视口内的局部容器，复用点选时的标题边界。
      if (
        box.width < 180 ||
        box.height < 64 ||
        box.top >= view.innerHeight ||
        box.bottom <= 0 ||
        box.left >= view.innerWidth ||
        box.right <= 0 ||
        isPageSurface(el) ||
        !regionLabel(el)
      )
        continue
    }
    if (!explicit && el.closest('[role=tablist],[role=search]')) continue
    if (
      isPageSurface(el) ||
      (box.width >= view.innerWidth * 0.7 && box.height >= view.innerHeight * 0.55) ||
      !box.width ||
      !box.height ||
      !visible(el) ||
      isSensitive(el) ||
      blocked(el)
    ) {
      omitted.add(el)
      continue
    }
    const key = [box.x, box.y, box.width, box.height].map(Math.round).join(',')
    const other = boxes.get(key)
    if (other && (other.contains(el) || el.contains(other))) {
      if (priority(el) <= priority(other)) {
        omitted.add(el)
        continue
      }
      choices.delete(other)
      omitted.add(other)
    }
    boxes.set(key, el)
    choices.set(el, group)
    if (!explicit) extra++
  }
  removeShells(choices, clusters, omitted)
  const regions = new Map<Element, string>()
  for (const [el, group] of choices) {
    let item = known.get(el)
    if (!item) {
      item = describe(el, 'n' + (items.length + 1))
      nodes.set(item.id, el)
      items.push(item)
    } else Object.assign(item, describe(el, item.id))
    item.kind = 'region'
    item.context = (
      position(item.rect, el.ownerDocument.defaultView!) +
      (isOptionRow(el, group) ? ' · 分类标签 · ' : ' · ') +
      group.count +
      ' 个控件 · ' +
      [...group.names].join('、')
    ).slice(0, 180)
    regions.set(el, item.id)
  }
  const hierarchy = items.filter((item) => {
    const el = nodes.get(item.id)!
    if (omitted.has(el)) {
      nodes.delete(item.id)
      return false
    }
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const id = regions.get(parent)
      if (id) {
        item.parentId = id
        break
      }
    }
    return true
  })
  const additions = cardGroups(clusters.keys(), blocked)
  return { hierarchy: [...hierarchy, ...additions.items], groups: additions.groups }
}
