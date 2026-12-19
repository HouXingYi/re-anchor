/**
 * @file 单文档页面元素发现扫描器与带身份失效校验的弱引用元素注册表。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts` 持有 `pageElements`，响应 `capture.discover`、`capture.resolve`、
 *   `capture.layer` 与 `capture.hint`；同时 `indexElements` 也可在离线测试或回放实验室直接调用。
 * - 下游：遍历文档与 Open Shadow DOM 采集可见控件与主标题，调用 `locator/structure.ts`（`addStructure`）
 *   补齐地标/推断区域层级与大图卡片组，并通过 `protocol/wire.ts`（`shortlist`）执行单文档预算截断。
 */
import { accessibleName, roleOf, visible } from '@re-anchor/matcher'
import {
  buttonToken,
  customControl,
  iconButtonName,
  interactive,
  isPageSurface,
  isSensitive,
  pointerButton,
  primaryHeading,
  safeText,
} from './controls'
import { landmarkSelector } from './landmarks'
import { addStructure } from '../locator/structure'
import { isAreaContainer, regionLabel } from './regions'
import { findRepeatingCard } from './repeating-cards'
import { currentCards, type CardGroup } from './card-groups'
import { documentPrefix, elementLimit, shortlist, type DiscoveredElement } from '../protocol/wire'

/** 发现阶段视为上下文区域边界的容器选择器。 */
const region = landmarkSelector + ',main,table,[role=dialog]'

/** 用于提取行上下文文本与检测虚拟列表行复用的行级容器选择器。 */
const row = 'tr,li,[role=row],[role=listitem],.row'

/** 标准发现目标选择器（原生交互控件、自定义控件与语义区域），编号前缀为 `n`。 */
const standard = [interactive, customControl, region].join(',')

/** 完整显式发现选择器（在标准目标基础上纳入页面一级主标题）。 */
const discoverable = [standard, primaryHeading].join(',')

/** 单次 DOM 遍历最多访问的元素节点数上限，防止超大页面阻塞主线程。 */
const maxVisited = 24000

/** 常见 WAI-ARIA 地标角色到简洁中文区域名称的映射表。 */
const labels = new Map(
  Object.entries({
    banner: '页眉',
    header: '页眉',
    navigation: '导航栏',
    menu: '菜单',
    menubar: '菜单栏',
    toolbar: '工具栏',
    tablist: '分类栏',
    search: '搜索区',
    complementary: '侧边栏',
    contentinfo: '页脚',
    group: '控件组',
    region: '页面区域',
  }),
)

/**
 * 为语义区域提取可读名称：依次优先 `aria-label`、内部首个可见非敏感标题、角色中文映射表，最后退回 `fallback`。
 *
 * @param el 区域元素
 * @param fallback 兜底名称（默认为标签名）
 * @returns 脱敏后的区域名称
 */
function title(el: Element, fallback = el.localName) {
  const label = el.getAttribute('aria-label')?.trim()
  if (label) return safeText(label)
  const heading = el.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6,[role=heading]')
  if (heading && visible(heading) && !isSensitive(heading) && heading.innerText?.trim())
    return safeText(heading.innerText)
  return labels.get(roleOf(el)) ?? safeText(fallback)
}

/**
 * 向上收集元素所属的最多两层父区域名称，以 ` / ` 拼接（最长 100 字符），为 AI 与用户提供清晰位置上下文。
 *
 * @param el 目标元素
 * @returns 形如 `页眉 / 个人设置` 的所属区域路径
 */
function surroundings(el: Element) {
  const labels: string[] = []
  for (
    let area = el.parentElement?.closest(region);
    area && labels.length < 2;
    area = area.parentElement?.closest(region)
  ) {
    const label = title(area)
    if (!labels.includes(label)) labels.unshift(label)
  }
  return labels.join(' / ').slice(-100)
}

/**
 * 提取单个控件或区域的统一展示名称（自动脱敏）。
 * 对非标准控件但命中 `pointerButton` 的无文字图标按钮，额外调用 `iconButtonName` 推断“搜索按钮”等语义名。
 *
 * @param el 目标元素
 * @returns 脱敏后的展示名称
 */
export function elementName(el: Element) {
  if (el.matches(region)) return title(el)
  return safeText(
    el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('placeholder') ||
      accessibleName(el) ||
      (!el.matches(discoverable) && pointerButton(el) ? iconButtonName(el) : ''),
  )
}

/**
 * 将真实 DOM 元素序列化为供宿主和 AI 消费的 `DiscoveredElement` 描述项。
 *
 * @param el 真实 DOM 元素
 * @param id 本轮分配的元素编号
 * @param area 是否按区域模式生成描述（区域项清空 `context`，交由结构层填写统计摘要）
 * @returns 序列化后的发现条目
 */
function describeElement(el: Element, id: string, area = false): DiscoveredElement {
  const bounds = el.getBoundingClientRect()
  const context = el.closest<HTMLElement>(row) ?? (el.matches(region) ? el : el.parentElement)
  return {
    id,
    role: !area && !el.matches(discoverable) ? 'button' : roleOf(el).slice(0, 32),
    name:
      (area && regionLabel(el)) ||
      (area && !el.matches(region)
        ? title(el, el.getAttribute('title') || '控件组')
        : elementName(el)),
    region: surroundings(el),
    context:
      area || el.matches(landmarkSelector)
        ? ''
        : safeText(context instanceof HTMLElement ? context.innerText : el.textContent || '').slice(
            0,
            180,
          ),
    rect: {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    },
  }
}

/**
 * 在指定文档（含全部可见 Open Shadow 根）中显式扫描可选控件、区域结构与大图卡片组。
 * 性能与预算控制：
 * - 节点遍历上限 `24,000`；
 * - 样式推断（`getComputedStyle` 检查 `cursor: pointer`）分配独立预算：普通容器 `1500` 次、带 btn/button 类名 `500` 次，
 *   最多推断 `64` 个样式按钮，防止大页面前部的普通 `div` 耗尽预算导致后部按钮漏检；
 * - 带 `intent` 时先按 `elementLimit * 4` 宽收集再由 `shortlist` 择优裁剪到 `elementLimit`（300），
 *   确保用户点名的后部按钮和当前选区/参照项不会被过早截断。
 *
 * @param root 目标文档对象
 * @param blocked 屏蔽状态判断谓词
 * @param intent 用户意图文本
 * @param explore 是否开启二次探索模式
 * @param selected 当前草稿已选节点或卡片组（保证在截断中优先保留）
 * @param reference 用户新点选参照节点或卡片组（保证在截断中优先保留）
 * @returns 经截断后的发现列表、编号到节点/卡片组的映射、截断标志以及命中的 `preferred`/`anchor` 条目
 */
export function indexElements(
  root: Document,
  blocked: (el: Element) => boolean = () => false,
  intent = '',
  explore = false,
  selected?: Element | CardGroup,
  reference?: Element | CardGroup,
) {
  const elements: DiscoveredElement[] = []
  const nodes = new Map<string, Element>()
  // 样式探测只在采集时进行。为明显的按钮单独预留预算，避免被大量普通容器耗尽。
  let genericChecks = 1500,
    buttonChecks = 500,
    inferred = 0
  function discoverableControl(el: Element) {
    if (el.matches(discoverable)) {
      // 主标题内部纯包裹文字的 div[title]/span[title] 不单独作为自定义控件重复收录
      if (el.matches('div[title],span[title]') && el.parentElement?.closest(primaryHeading))
        return el.matches(interactive)
      return true
    }
    if (inferred >= 64 || (!el.matches('div,span,i,li') && !el.localName.includes('-')))
      return false
    const remaining = buttonToken.test(el.getAttribute('class') ?? '')
      ? buttonChecks--
      : genericChecks--
    if (remaining <= 0 || !pointerButton(el)) return false
    inferred++
    return true
  }
  let standardCount = 0
  let visited = 0,
    truncated = false
  function visit(base: Document | ShadowRoot) {
    const walker = root.createTreeWalker(base, NodeFilter.SHOW_ELEMENT)
    for (let node = walker.nextNode(); node && !truncated; node = walker.nextNode()) {
      if (++visited > maxVisited) {
        truncated = true
        return
      }
      const el = node as Element
      if (el.shadowRoot && !el.closest('[inert],[hidden],[aria-hidden=true]')) visit(el.shadowRoot)
      if (
        !discoverableControl(el) ||
        el.closest('[inert]') ||
        !visible(el) ||
        isSensitive(el) ||
        blocked(el)
      )
        continue
      if (elements.length >= elementLimit * (intent ? 4 : 1)) {
        truncated = true
        return
      }
      // 新增的标题和样式推断按钮独立编号，实验室归档中的原始控件编号保持稳定。
      const id = el.matches(standard) ? 'n' + ++standardCount : 'x' + (elements.length + 1)
      elements.push(describeElement(el, id))
      nodes.set(id, el)
    }
  }
  visit(root)
  const { hierarchy, groups } = addStructure(elements, nodes, blocked, explore, (el, id) =>
    describeElement(el, id, true),
  )

  /** 在本轮结构结果中定位当前草稿选区或点选参照；若未在主动发现列表中，则补充为可引用条目供 AI 直接关联。 */
  function candidate(layer?: Element | CardGroup) {
    if (!layer) return
    if (layer instanceof Element) {
      const existing = hierarchy.find(({ id }) => nodes.get(id) === layer)
      if (existing) return existing
      const area = isAreaContainer(layer)
      if (
        !visible(layer) ||
        isSensitive(layer) ||
        isPageSurface(layer) ||
        blocked(layer) ||
        (!area && !layer.matches(discoverable) && !pointerButton(layer))
      )
        return
      const id = 'layer' + nodes.size
      const base = describeElement(layer, id, area)
      const repeating = area ? findRepeatingCard(layer, true) : undefined
      const preview = safeText(
        layer instanceof HTMLElement ? layer.innerText : layer.textContent || '',
      ).slice(0, 140)
      const context = repeating
        ? '重复卡片 · 第 ' +
          repeating.index +
          ' 张 / 共 ' +
          repeating.allCards.length +
          ' 张' +
          (preview ? ' · ' + preview : '')
        : base.context || preview
      const item: DiscoveredElement = {
        ...base,
        ...(area && { kind: 'region' as const }),
        context: context.slice(0, 180),
      }
      nodes.set(id, layer)
      hierarchy.push(item)
      return item
    }
    const cards = currentCards(layer, blocked)
    if (!cards) return
    const found = hierarchy.find(({ id }) => {
      const group = groups.get(id)
      return (
        group &&
        group.source.deref() === layer.source.deref() &&
        group.cards.length === cards.length &&
        group.cards.every((ref, i) => ref.deref() === cards[i])
      )
    })
    if (found) return found
    // 任意卡位组合未必是本轮主动发现的完整行、列或整区。
    const bounds = cards.map((node) => node.getBoundingClientRect())
    const x = Math.round(Math.min(...bounds.map((rect) => rect.left)))
    const y = Math.round(Math.min(...bounds.map((rect) => rect.top)))
    const item: DiscoveredElement = {
      id: 'selection' + groups.size,
      kind: 'region',
      role: 'group',
      name: safeText(layer.fingerprint.intent),
      region: '',
      context: '当前选定的 ' + cards.length + ' 个卡位',
      rect: {
        x,
        y,
        width: Math.round(Math.max(...bounds.map((rect) => rect.right))) - x,
        height: Math.round(Math.max(...bounds.map((rect) => rect.bottom))) - y,
      },
    }
    groups.set(item.id, layer)
    hierarchy.push(item)
    return item
  }
  const preferred = candidate(selected)
  const anchor = candidate(reference)
  const retained = shortlist(hierarchy, intent, preferred?.id, anchor?.id)
  if (retained.length === hierarchy.length)
    return { elements: retained, nodes, groups, truncated, preferred, anchor }
  const keep = new Set(retained.map((item) => item.id))
  return {
    elements: retained,
    preferred,
    anchor,
    nodes: new Map([...nodes].filter(([id]) => keep.has(id))),
    groups: new Map([...groups].filter(([id]) => keep.has(id))),
    truncated: true,
  }
}

/**
 * 为当前文档维护带 `documentEpoch` 前缀的元素与卡片组短期注册表（LRU 上限 `elementLimit * 5 = 1500` 条）。
 * 在 AI 思考或等待用户确认期间，绝不按顺序重新猜节点：若原节点被替换、隐藏、移出父区域、更名、改变角色或
 * 所在虚拟列表行内容发生复用变更，反查立刻拒绝沿用旧编号。
 *
 * @param epoch 当前文档唯一纪元
 * @param blocked 屏蔽状态判断谓词
 * @returns 提供 `remember`、`rememberGroup`、`lookup`、`lookupLayer`、`discover`、`group` 方法的注册表控制器
 */
export function pageElements(epoch: string, blocked: (el: Element) => boolean) {
  const prefix = documentPrefix(epoch)
  let sequence = 0
  type Entry = {
    ref?: WeakRef<Element>
    evidence?: DiscoveredElement
    ownerRow?: string
    group?: CardGroup
    layerLabel?: string
    layerHref?: string | null
  }
  const registry = new Map<string, Entry>()

  // 区域摘要包含动态选项，不能拿来判断行身份。另保留当前行的脱敏文本，阻止复用后的错选。
  function ownerRow(el: Element) {
    const current = el.closest<HTMLElement>(row)
    if (!current) return
    return safeText(current.innerText || '')
  }

  /** 生成带文档纪元前缀的唯一短 ID 并写入注册表（超出 1500 条时淘汰最旧记录）。 */
  function register(value: Entry) {
    const id = prefix + (++sequence).toString(36)
    registry.set(id, value)
    if (registry.size > elementLimit * 5) registry.delete(registry.keys().next().value!)
    return id
  }

  /** 提取层级节点短期稳定性比对用的文本快照。 */
  function layerLabel(el: Element) {
    return safeText(
      el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent?.slice(0, 180) ||
        '',
    )
  }

  /** 登记一个普通 DOM 元素（带发现证据时记录所属行文本；作为点选层级时记录标签与 `href`）。 */
  function remember(el: Element, evidence?: DiscoveredElement) {
    return register({
      ref: new WeakRef(el),
      evidence,
      ownerRow: evidence && ownerRow(el),
      layerLabel: evidence ? undefined : layerLabel(el),
      layerHref: evidence ? undefined : el.getAttribute('href'),
    })
  }

  /** 登记一个卡片组对象。 */
  function rememberGroup(group: CardGroup) {
    return register({ group })
  }

  /**
   * 按 ID 反查存活 DOM 节点。
   * 当 `discovered = true` 时执行严格反复用校验：核对控件仍可发现、仍位于原父区域内、
   * 名称/角色/所属分区及所属行脱敏文本均未发生变化。
   *
   * @param id 元素编号
   * @param discovered 是否按发现候选的严格一致性规则复核
   * @returns 有效的真实 DOM 元素；失效则返回 `undefined`
   */
  function lookup(id: string, discovered = false) {
    const stored = registry.get(id)
    const el = stored?.ref?.deref()
    if (!el || !visible(el) || isSensitive(el) || blocked(el)) return
    if (discovered) {
      const previous = stored?.evidence
      if (!previous) return
      if (!previous.kind && !el.matches(discoverable) && !pointerButton(el)) return
      const parent = previous.parentId && registry.get(previous.parentId)?.ref?.deref()
      if (previous.parentId && (!parent || !parent.contains(el))) return
      const actual = describeElement(el, id, previous.kind === 'region')
      if (
        previous.name !== actual.name ||
        previous.role !== actual.role ||
        previous.region !== actual.region ||
        stored.ownerRow !== ownerRow(el)
      )
        return
    }
    return el
  }

  /**
   * 反查点选层级节点，确认节点仍在文档树中、非 `inert`、非整页表面，且标签与 `href` 未被站点复用改写。
   *
   * @param id 点选层级编号
   * @returns 存活且未被复用的层级节点；否则返回 `undefined`
   */
  function lookupLayer(id: string) {
    const el = lookup(id)
    const remembered = registry.get(id)
    if (
      el?.isConnected &&
      !el.closest('[inert]') &&
      !isPageSurface(el) &&
      remembered?.layerLabel === layerLabel(el) &&
      remembered.layerHref === el.getAttribute('href')
    )
      return el
  }

  /**
   * 执行单文档完整发现，将临时内部编号统一改写为带文档纪元前缀的注册表编号，
   * 同步重写所有 `parentId` 引用，并产出 `selection`/`reference` 的最新位置提示。
   *
   * @param intent 用户意图文本
   * @param explore 是否开启二次探索模式
   * @param layerId 当前草稿的已选层级编号
   * @param referenceId 用户新点选的参照元素编号
   * @returns 编号就绪的元素列表、截断标志与可选的选区/参照提示
   */
  function discover(intent = '', explore = false, layerId?: string, referenceId?: string) {
    const layer = (id?: string) => (id ? (registry.get(id)?.group ?? lookupLayer(id)) : undefined)
    const active = layer(layerId)
    const anchor = layer(referenceId)
    const {
      elements,
      nodes,
      groups,
      truncated,
      preferred,
      anchor: referenceCandidate,
    } = indexElements(document, blocked, intent, explore, active, anchor)
    // 父区域可能排在子控件之后，需在本轮所有编号分配完再替换引用。
    const ids = new Map<string, string>()
    for (const item of elements) {
      const group = groups.get(item.id)
      ids.set(item.id, group ? rememberGroup(group) : remember(nodes.get(item.id)!, item))
    }
    for (const item of elements) {
      item.id = ids.get(item.id)!
      if (item.parentId) item.parentId = ids.get(item.parentId)
    }
    function hint(layer?: Element | CardGroup, candidate?: DiscoveredElement) {
      const description =
        layer instanceof Element ? describeElement(layer, '', isAreaContainer(layer)) : candidate
      if (!description) return
      const { name, role, rect } = description
      return { id: candidate?.id, name, role, rect: { ...rect } }
    }
    const selection = hint(active, preferred)
    const reference = hint(anchor, referenceCandidate)
    return { elements, truncated, ...(selection && { selection }), ...(reference && { reference }) }
  }

  return {
    remember,
    rememberGroup,
    lookup,
    lookupLayer,
    discover,
    group: (id: string) => registry.get(id)?.group,
  }
}
