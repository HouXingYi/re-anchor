/**
 * @file 页面结构层级构建器：从已发现控件自底向上聚类，推断横向工具栏/分类栏/侧栏/资料卡等语义区域，
 *       去重同尺寸空壳并汇总大图旁视觉卡片组，为所有元素建立无环父子层级（`parentId`）。
 *
 * 上下游位置：
 * - 上游：由 `discovery/discovery.ts`（`indexElements`）在完成叶子控件扫描后调用 `addStructure`。
 * - 下游：依赖 `discovery/controls.ts`、`discovery/landmarks.ts`、`discovery/regions.ts` 与
 *   `discovery/card-groups.ts`，输出带完整区域层级与卡片组映射的候选结构。
 */
import { visible } from '@re-anchor/matcher'
import { customControl, interactive, isPageSurface, isSensitive } from '../discovery/controls'
import { landmarkSelector, navigationSelector } from '../discovery/landmarks'
import { cardGroups } from '../discovery/card-groups'
import { isCarousel, regionLabel } from '../discovery/regions'
import type { DiscoveredElement } from '../protocol/wire'

/** 发现条目的整像素边界框类型别名。 */
type Bounds = DiscoveredElement['rect']

/** 参与自底向上区域聚类的交互控件选择器。 */
const controls = interactive + ',' + customControl

/**
 * 单个祖先容器在其子树中汇集的已获准控件统计信息。
 * 只有从多条子分支汇合而成的容器（`multipleBranches === true`）才会成为推断区域，
 * 避免同一条单链上的多层无意义包装壳各自变成重复区域候选。
 */
type Cluster = {
  /** 首次汇总进该容器的直接子分支节点，用于判断是否出现第二条独立子分支。 */
  firstBranch: Element
  /** 是否包含来自至少两个不同直接子分支的控件。 */
  multipleBranches: boolean
  /** 收集前 7 个不重复子控件短名称，用于生成区域上下文摘要。 */
  names: Set<string>
  /** 属于标签/选项控件（`[role=tab]`/`[aria-selected]`/`[aria-pressed]`）的数量。 */
  options: number
  /** 汇入该容器的已获准子控件总数。 */
  count: number
  /** 全部子控件中心点的 X 轴最小值。 */
  minX: number
  /** 全部子控件中心点的 Y 轴最小值。 */
  minY: number
  /** 全部子控件中心点的 X 轴最大值。 */
  maxX: number
  /** 全部子控件中心点的 Y 轴最大值。 */
  maxY: number
}

/**
 * 将单个已获准控件的几何中心点与元数据沿父链向上累计到各级祖先聚类中
 * （常规发现向上 9 层，二次深度探索 `explore=true` 放宽至 14 层）。
 *
 * @param clusters 祖先元素 -> 聚类统计表
 * @param el 当前控件元素
 * @param entry 该控件对应的发现条目
 * @param explore 是否处于二次探索模式
 */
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

/**
 * 根据区域外接框在当前视口中的几何方位，生成简洁的中文空间方位描述（左侧/右侧/顶部/底部/页面内）。
 *
 * @param rect 区域外接矩形
 * @param view 所属窗口对象
 * @returns 方位词
 */
function position(rect: Bounds, view: Window) {
  const { x, y, width, height } = rect
  if (height >= width && height >= view.innerHeight * 0.3)
    return x + width / 2 < view.innerWidth / 2 ? '左侧' : '右侧'
  if (y >= -height / 2 && y <= Math.min(140, view.innerHeight * 0.2)) return '顶部'
  if (y >= view.innerHeight * 0.8 && y < view.innerHeight) return '底部'
  return '页面内'
}

/**
 * 对没有显式 ARIA 地标的 `div`/`ul`/`ol`/自定义组件执行纯几何形态推断，识别四种典型业务栏位：
 * 1. **紧凑资料卡**（宽 `200..540`、高 `64..180`、至少 3 控件、含图片且左右/上下均有跨度），避免把资料卡扩成整条侧栏；
 * 2. **横向导航/分类/工具栏**（`across`：高 `<= 140`、宽 `> 2*高`、控件水平跨度 `>= 25%` 且垂直离散 `< 55%`
 *    确保所有控件落在同一条横向带内，排除把 `position: fixed` 页眉和侧栏错误拼成一栏）：
 *    全员为选项标签，或宽达到 `min(420, 视口50%)`，或至少 3 控件且宽 `>= 180`、高 `<= 64`、水平跨度 `>= 50%`；
 * 3. **纵向侧边栏**（`down`：高 `> 宽`、高 `>= 视口30%`、宽 `< 视口40%` 且控件垂直跨度 `>= 25%`）；
 * 4. **二次探索小分组**（`explore=true` 且满足 `across` 或 `down` 且尺寸 `>= 64×18px`）。
 *
 * @param el 候选非地标容器
 * @param group 该容器的控件聚类统计
 * @param box 该容器的视口边界矩形
 * @param view 所属窗口对象
 * @param explore 是否开启二次探索模式
 * @returns 是否推断为独立区域候选
 */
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

/**
 * 为位置与尺寸完全重叠的嵌套容器分配语义优先级（轮播=4 > 导航栏=3 > 页眉/页脚/侧栏=2 > 其他地标=1 > 推断容器=0），
 * 确保同框嵌套时保留最具语义价值的区域节点、剔除无意义外层/内层空壳。
 */
function priority(el: Element) {
  if (isCarousel(el)) return 4
  if (el.matches(navigationSelector)) return 3
  if (el.matches('header,footer,aside,[role=contentinfo],[role=complementary]')) return 2
  return el.matches(landmarkSelector) ? 1 : 0
}

/** 判断区域是否为分类标签行（显式 `[role=tablist]` 或内部全部控件均为选项/标签且至少 2 个）。 */
function isOptionRow(el: Element, group: Cluster) {
  return el.matches('[role=tablist]') || (group.count >= 2 && group.options === group.count)
}

/**
 * 剪除包裹在分类标签栏或搜索区外部的滚动裁剪壳与混杂相邻广告/左右翻页按钮的无名包装层：
 * 等待全部控件归组后再统一扫描，避免因为相邻广告先出现而错误保留混杂外层。
 *
 * @param choices 已选中的候选区域集合（会就地删除冗余外层）
 * @param clusters 全部祖先聚类表
 * @param omitted 记录被剔除节点的集合，防止后续又作为普通条目保留
 */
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

/**
 * 为已发现的扁平控件列表补全区域结构层、父子归属（`parentId`）与大图旁卡片组：
 * 1. 从全部非地标控件自底向上聚类到各级祖先；
 * 2. 结合显式地标、几何形态推断（`inferredArea`）与带标题/轮播内容模块（`regionLabel`）筛选区域
 *    （非地标推断区域常规上限 16 个、二次探索上限 36 个；剔除宽 >= 70% 且高 >= 55% 的整页布局外壳）；
 * 3. 对同像素边界重叠的嵌套容器按 `priority` 去重，并调用 `removeShells` 清除多余滚动壳；
 * 4. 补写每个条目的最近有效父区域 `parentId`，并追加 `cardGroups` 发现的大图相邻卡片组。
 *
 * @param items 当前已发现的扁平元素数组
 * @param nodes 编号 -> DOM 节点映射表（会同步增删）
 * @param blocked 屏蔽状态判断谓词
 * @param explore 是否开启二次探索模式
 * @param describe 将新发现区域元素序列化为 `DiscoveredElement` 的回调
 * @returns 含完整父子层级和卡片组的 `hierarchy` 数组与卡片组索引 `groups`
 */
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
