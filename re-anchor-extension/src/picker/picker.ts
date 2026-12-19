/**
 * @file 鼠标点选交互状态机、层级链管理、悬浮面板 F8 捕获与发现/解析统一协调器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts` 实例化并接收捕获阶段输入事件（`handle`）及所有 `capture.*` 控制命令。
 * - 下游：整合 `discovery/*`（页面元素发现、卡片组、区域、分组解析）、`locator/*`（基础/语义/派生/局部位置指纹）、
 *   `picker/popup.ts` 与 `picker/popup-evidence.ts`（悬浮面板关联与取证），并驱动 `overlay.hover` 绘制蓝色提示外框。
 */
import {
  popupBounds,
  roleOf,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import type { AdviceStrategy, TextFilter } from '../../../contracts/policy'
import { generate } from '../locator/locator'
import { extractDomTree } from '../selector/dom-tree'
import { pickCssRule, testCssSelector } from '../selector/selector-rule'
import {
  clickable,
  customControl,
  interactive,
  isPageSurface,
  isSensitive,
} from '../discovery/controls'
import { headingSelector, pointedHeading } from '../discovery/headings'
import { pageElements } from '../discovery/discovery'
import {
  captureCards,
  cardGap,
  cardLayers,
  currentCards,
  findCardSlot,
  type CardGroup,
} from '../discovery/card-groups'
import { expandCardGroup, resolveGroups } from '../discovery/resolve-groups'
import { semanticCandidate } from '../locator/semantic'
import { enrich } from '../locator/strategies'
import { areaAt, pickArea, isAreaContainer } from '../discovery/regions'
import { repeatingCardPick, resolveStrategy } from '../discovery/repeating-cards'
import {
  declaredPanels,
  findPopup,
  popupBlocked,
  popupForTrigger,
  popupLabel,
  triggerForPointer,
  type PopupSelection,
} from './popup'
import { popupEvidence } from './popup-evidence'
import { scopedPosition } from '../locator/scoped-position'
import { shortlist, type DiscoveredElement, type ElementGroup, type Scope } from '../protocol/wire'

/** 上报页面事件的回调函数签名。 */
type Send = (type: string, payload: unknown) => void

/** 层级选择器中将常见标签/角色映射为简洁中文标签的优先级对照表。 */
const layerLabels: [string, string][] = [
  ['a[href],[role=link]', '链接'],
  ['button,[role=button]', '按钮'],
  [headingSelector, '标题'],
  ['nav,[role=navigation]', '导航'],
  ['tr,[role=row]', '行'],
  ['section,article', '模块'],
  ['span', '内层内容'],
  ['div', '容器'],
  ['i', '图标'],
]

/**
 * 为层级切换下拉列表生成人类可读的节点名称（`中文类别 · 宽×高`）。
 *
 * @param el 层级链中的单个元素
 * @returns 形如 `按钮 · 88×32` 的层级显示名
 */
function layerName(el: Element) {
  const label = layerLabels.find(([selector]) => el.matches(selector))?.[1] ?? el.localName
  const { width, height } = el.getBoundingClientRect()
  return label + ' · ' + Math.round(width) + '×' + Math.round(height)
}

/**
 * 根据用户实际点击/悬停的叶子元素推断默认选中目标：
 * - 先经 `clickable()` 归并到真实交互控件或同尺寸透明包装；
 * - 主标题（`h1`）仅代表标题本身，不连带选整栏；
 * - 位于带标题模块或地标容器留白处的点击提升到该区域，但若区域包含全屏播放器或属于整页布局面则退回标题或放弃。
 *
 * @param leaf 鼠标事件命中的最内层叶子元素
 * @returns 默认选中的目标元素；落在大面积整页背景上时返回 `undefined`
 */
/**
 * CSS-First 悬停/点选目标规范化（借鉴原插件 `optimizeElementInspector`）：
 * 1. 若指针落在透明动画/占位覆盖层（如 GitHub 首页 `opacity: 0` 的拆分词 `<span class="word">` 或卡片透明蒙层），
 *    先向上找到最近的可见非整页祖先，绝不误报 `OBSCURED_TARGET`；
 * 2. 若指针落在原生交互控件内部（如按钮里的图标 `svg`/`span`）或标题内部拆词 `span`，归并到该控件/标题；
 * 3. 若父元素宽高与当前节点几乎重合（误差 <= 1px）且不是 `html`/`body`，向上合并到外层包装；
 * 4. 永不拒绝 CSS Modules 哈希类名容器、嵌套 `<div>`、重复卡片或 `<h1>` 介绍区。
 */
function cssPickTarget(leaf: Element): Element | undefined {
  if (leaf.matches('html,body')) return
  let cur: Element | null = leaf
  while (cur && !cur.matches('html,body') && !visible(cur)) {
    cur = cur.parentElement
  }
  if (!cur || cur.matches('html,body')) return
  let el: Element =
    cur.closest('a[href],button,input,select,textarea,summary,[role=button],[role=link]') ??
    (cur.matches('span,b,i,em,strong,small,mark,font')
      ? (cur.closest('h1,h2,h3,h4,h5,h6,[role=heading]') ?? cur)
      : cur)
  while (el.parentElement && !el.parentElement.matches('html,body')) {
    const parent = el.parentElement
    const inner = el.getBoundingClientRect()
    const outer = parent.getBoundingClientRect()
    if (
      Math.abs(inner.width - outer.width) <= 1 &&
      Math.abs(inner.height - outer.height) <= 1 &&
      Math.abs(inner.x - outer.x) <= 1 &&
      Math.abs(inner.y - outer.y) <= 1
    ) {
      el = parent
      continue
    }
    break
  }
  return el
}

function pickTarget(leaf: Element) {
  const control = clickable(leaf)
  if (isPageSurface(control)) return
  // 主标题不代表整栏。其他标题可指代榜单等模块，但不连带选中播放器或整页布局。
  const title = pointedHeading(leaf)
  if (title?.matches('h1,[role="heading"][aria-level="1"]')) return title
  const area = areaAt(control)?.el
  if (!area) return control
  const surface = isPageSurface(area)
  if (title && (surface || area.querySelector('video,audio,iframe[allowfullscreen]'))) return title
  if (!surface) return area
}

/**
 * 将当前文档绑定的顶层跨 frame 作用域前缀（`scope.roots`）合并到本轮产出的所有候选指纹中，
 * 确保子 iframe 内采集的指纹可从顶层页面唯一路由回来。
 *
 * @param scope 当前文档的顶层作用域绑定
 * @param fingerprints 待补全作用域的指纹集合
 */
function applyFrameScope(scope: Scope, fingerprints: FingerprintV1[]) {
  if (!scope.roots.length) return
  for (const fp of new Set(fingerprints)) {
    fp.scope = { ...scope, roots: [...scope.roots, ...fp.scope.roots] }
  }
}

/**
 * 为单个非区域控件生成并核验多策略候选指纹：
 * 1. 先调用 `generate()` + `enrich()` 得到基础与派生候选；
 * 2. 若控件含静态 `title` 且无行身份，或缺乏唯一单项候选，补充 `semanticCandidate()`；
 * 3. 若命中已核验的唯一单项候选（`cardinality === 'one' && count === 1`）则直接设为首选；
 * 4. 否则尝试补充显式局部位置候选 `scopedPosition()`，并标记为 `clarification: { kind: 'ambiguous' }` 请用户主动确认。
 *
 * @param el 待生成指纹的目标控件
 * @param adapter 本地 DOM 匹配适配器
 * @returns 含首选指纹、候选列表及可选澄清提示的采集结果
 */
function pickControl(el: Element, adapter: LocalRootAdapter) {
  const result = generate(el)
  const candidates = enrich(result.candidates, el, adapter)
  const hasStaticTitle = el.hasAttribute('title') && !result.fingerprint.identity
  if (hasStaticTitle || !candidates.some((c) => c.fingerprint.target.cardinality === 'one')) {
    const semantic = semanticCandidate([el], '', adapter)
    if (semantic) candidates.unshift(semantic)
  }
  const single = candidates.find((c) => c.fingerprint.target.cardinality === 'one' && c.count === 1)
  if (single) {
    return {
      ...result,
      candidates: [single, ...candidates.filter((c) => c !== single)],
      fingerprint: single.fingerprint,
      intent: single.fingerprint.intent,
    }
  }
  const position = scopedPosition(el, adapter)
  if (position) candidates.unshift(position)
  const fingerprint = candidates[0]?.fingerprint ?? result.fingerprint
  // 没有已验证候选时，主指纹仅保留为本地澄清线索，不能作为已选方案。
  const intent = position
    ? '确认所选控件的定位方式'
    : candidates.length
      ? '确认整组控件的定位范围'
      : '确认要定位的页面控件'
  if (!candidates.length) fingerprint.intent = intent
  return {
    intent,
    fingerprint,
    candidates,
    clarification: { kind: 'ambiguous' as const },
    summary: position
      ? '可以按当前区域内的位置匹配，请核对后主动选择。'
      : candidates.length
        ? '当前只能核实整组，若只需一个请缩小范围。'
        : '当前证据不够区分控件，请补充范围或重新点选。',
  }
}

/**
 * 创建当前文档的点选、层级切换、悬浮面板取证、元素发现与批量解析状态机。
 *
 * @param epoch 当前文档唯一纪元
 * @param send 事件上报回调（`capture.picked`、`capture.cancelled`、`capture.error`）
 * @param scope 读取当前文档顶层作用域绑定的函数
 * @param hover 驱动闭合覆盖层绘制蓝色悬停提示框的回调
 * @param adapter 本地 DOM 匹配适配器
 * @param blocked 判断节点是否被长期或试用屏蔽覆盖的谓词
 * @param policyBlocked 仅判断节点是否被长期策略屏蔽的谓词（用于悬浮面板证据复验，隔离临时预览）
 * @returns 暴露 `discover`、`attested`、`hint`、`resolve`、`layer`、`pick`、`cancel`、`handle`、`picking`、`selected` 的控制器
 */
export function picker(
  epoch: string,
  send: Send,
  scope: () => Scope | undefined,
  hover: (el?: Element | Element[], popup?: boolean) => void,
  adapter: LocalRootAdapter,
  blocked: (el: Element) => boolean,
  policyBlocked: (el: Element) => boolean = blocked,
) {
  const indexed = pageElements(epoch, blocked)
  /** 层级编号 -> 所属完整层级链的映射（LRU 上限 1200 条），确保切换上层后仍能无损切回当初点中的叶子。 */
  const layerSets = new Map<string, { id: string; name: string }[]>()
  const evidence = popupEvidence(epoch, adapter, policyBlocked)
  /** 悬浮面板层级 ID -> 已核验证据 ID 的映射（LRU 上限 128 条），支持面板收起后仍能切换回已核验的完整面板。 */
  const recordedLayers = new Map<string, string>()
  /** `capture.discover` 阶段发现的已展开悬浮面板编号 -> 面板弱引用缓存（LRU 上限 128 条）。 */
  const discoveredPopups = new Map<string, WeakRef<Element>>()
  let selected: Element | undefined
  /** 最近一次点选/F8/切层瞬间冻结的局部 DOM 片段（供 AI 对话使用，支持已收起的 hover 菜单）。 */
  let lastPickedContextHtml: string | undefined
  let picking = false
  /** 记录最近一次点选确认点击的坐标与时间戳，用于拦截浏览器随后派发的同位置双击第二击。 */
  let pickedClick: { x: number; y: number; time: number } | undefined
  let hovered: Element | undefined
  let pointer: Element | undefined
  let hoveredPopup: PopupSelection | undefined
  let pointerControl: Element | null = null
  /** 最近鼠标停留并离开过的候选浮层触发器 -> 时间戳映射（仅保留最新 4 个、3 秒有效期）。 */
  const recentTriggers = new Map<Element, number>()

  /** 向宿主发送 `capture.error` 事件。 */
  function fail(error: unknown) {
    send('capture.error', { reason: error instanceof Error ? error.message : 'CAPTURE_FAILED' })
  }

  /**
   * 为一次点选/解析结果生成固定的“选择层级”列表，并把链中每个节点 ID 都绑定回同一条链：
   * - 悬浮面板模式：仅提供目标控件（若非外壳）、完整面板外壳、触发控件这三个可独立核验层级；
   * - 卡片组模式：在卡位自身位置插入“当前卡 -> 同行 -> 同列 -> 整块”安全层级，跳过含大图和后续内容的外层；
   * - 普通模式：从原始 `leaf` 自底向上收集最多 20 层可见、非整页、未屏蔽且非敏感的祖先。
   *
   * @param target 当前默认选中的节点
   * @param leaf 最初点击的叶子节点（默认等于 `target`）
   * @param popup 可选的悬浮面板绑定对象
   * @param layout 可选的卡片组对象
   * @returns 完整层级列表 `layers` 与当前激活层 `layerId`
   */
  // 一次点选产生一条固定链。切到上层后仍能回到当初点中的子层，不重新推测最小元素。
  function levels(
    target: Element,
    leaf: Element = target,
    popup?: PopupSelection,
    layout?: CardGroup,
  ) {
    const layers: { id: string; name: string }[] = []
    let layerId: string | undefined
    function add(id: string, name: string) {
      layers.push({ id, name })
      layerSets.set(id, layers)
      if (layerSets.size > 1200) layerSets.delete(layerSets.keys().next().value!)
    }
    function addCards(group: CardGroup) {
      for (const option of cardLayers(group, blocked)) {
        const id = indexed.rememberGroup(option)
        if (option === group) layerId = id
        const { row, column, rows, columns, cells } = option.fingerprint.target.layoutGroup!
        const label =
          !row && !column && !cells ? '整块 · ' + rows + ' 行 × ' + columns + ' 列 · ' : ''
        add(id, label + option.fingerprint.intent)
      }
    }
    if (popup) {
      // 悬浮面板只提供可独立核验的层级，跳过虚拟列表和同时包含触发器的外部包装。
      layerId = indexed.remember(target)
      add(layerId, target === popup.panel ? popupLabel(popup) : layerName(target))
      if (target !== popup.panel && !popupBlocked(popup.panel, blocked)) {
        add(indexed.remember(popup.panel), popupLabel(popup))
      }
      if (!popupBlocked(popup.trigger, blocked))
        add(indexed.remember(popup.trigger), '触发控件 · ' + layerName(popup.trigger))
      return { layers, layerId }
    }
    // 整组可能没有独立的父节点，不能用包含大图和后续内容的外层代替。
    const fixed = layout && layout.cards.length === 1
    if (layout && !fixed) addCards(layout)
    for (
      let el: Element | null = leaf;
      el && !el.matches('html,body') && layers.length < 20;
      el = el.parentElement
    ) {
      if (
        !(el instanceof HTMLElement || el instanceof SVGElement) ||
        !visible(el) ||
        isPageSurface(el) ||
        blocked(el) ||
        isSensitive(el)
      )
        continue
      if (fixed && el === target) {
        addCards(layout)
        continue
      }
      const id = indexed.remember(el)
      if (el === target && !layout) layerId = id
      add(id, layerName(el))
    }
    return { layers, layerId }
  }

  /** 读取当前文档已绑定的顶层作用域；尚未完成跨 frame 握手时抛出 `ROOT_UNAVAILABLE`。 */
  function binding() {
    const current = scope()
    if (!current) throw Error('ROOT_UNAVAILABLE')
    return current
  }

  /** 核验单个卡片组并为其附加顶层跨 frame 作用域。 */
  function pickCards(layout: CardGroup) {
    const result = captureCards(layout, layout.fingerprint.intent, adapter, blocked)
    applyFrameScope(binding(), [result.fingerprint])
    return result
  }

  /**
   * 对点击叶子（或手动切换到的精确层 `exact = true`）执行采集与指纹生成：
   * 1. 优先识别大图旁已验证卡片组的单个卡位；
   * 2. 否则解析目标元素并依次尝试区域采集（`pickArea`）与控件采集（`pickControl`）；
   * 3. 若选中的区域容器内部已存在被屏蔽后代，则清空可执行候选仅作层级中转，防止扩大覆盖已屏蔽内容。
   *
   * @param leaf 起始叶子元素或精确目标元素
   * @param exact 是否禁止自动提升目标（切换层级时传 `true`）
   * @returns 选定目标、采集结果及可选的卡片组对象
   */
  /**
   * CSS-First 采集入口：对任意可见非敏感目标 100% 直接生成 `SelectorRuleV2`（标准 CSS 选择器 + 备用路径），
   * 并在点选那一瞬间同步完成命中计数与局部 DOM 快照冻结，绝不因哈希类名或重复结构而拒选。
   */
  function capture(leaf: Element, exact = false) {
    const current = binding()
    const target = exact ? leaf : cssPickTarget(leaf)
    if (!target || !visible(target) || target.closest('[inert]')) throw Error('OBSCURED_TARGET')
    const result = pickCssRule(target, adapter, current)
    lastPickedContextHtml = result.pickedContextHtml
    return { target, result, layout: undefined as CardGroup | undefined }
  }

  /** 结合最近 3 秒内鼠标经过的触发器线索与当前悬停浮层，查找 `leaf` 所属的悬浮面板。 */
  function popupAt(leaf: Element, strict = false) {
    const now = performance.now()
    const triggers = Array.from(recentTriggers)
      .filter(([, at]) => now - at < 3000)
      .map(([el]) => el)
    if (hoveredPopup?.panel.contains(leaf)) triggers.push(hoveredPopup.trigger)
    return findPopup(leaf, blocked, triggers, strict)
  }

  /** 在悬浮面板内，点到交互控件或自定义下拉选项（如带 `title` 的虚拟列表项）选该控件，点到面板空白或纯文本则直接选整块面板外壳。 */
  function popupTarget(leaf: Element, popup: PopupSelection) {
    const control = leaf.closest(interactive) ?? leaf.closest(customControl)
    return control && control !== popup.panel && popup.panel.contains(control)
      ? control
      : popup.panel
  }

  /**
   * 采集并签发悬浮面板证据；若当前选中的是面板内部控件，同步为完整面板外壳也签发一份同伴证据并互相关联，
   * 使面板收起后用户仍可在工作台直接切换到整块面板。
   *
   * @param popup 已解析的悬浮面板绑定对象
   * @param target 目标节点（面板外壳或内部控件）
   * @returns 含 `evidenceId` 的点选结果
   */
  function capturePopup(popup: PopupSelection, target: Element) {
    if (popupBlocked(target, blocked)) throw Error('OBSCURED_TARGET')
    const chain = levels(target, target, popup)
    const current = binding()
    const pick = evidence.create(popup, target, current, chain)
    if (chain.layerId) recordedLayers.set(chain.layerId, pick.evidenceId)
    if (target !== popup.panel) {
      // 离开网页后仍能回到这次已核验的完整面板。
      const parentLayer = chain.layers.find((entry) => indexed.lookup(entry.id) === popup.panel)
      if (parentLayer) {
        try {
          const parent = evidence.create(popup, popup.panel, current, {
            layers: chain.layers,
            layerId: parentLayer.id,
          })
          recordedLayers.set(parentLayer.id, parent.evidenceId)
          evidence.associate(pick.evidenceId, parent.evidenceId)
        } catch {
          // 保留已核验的内层。其他层级可以在展开面板后选取。
        }
      }
    }
    while (recordedLayers.size > 128) recordedLayers.delete(recordedLayers.keys().next().value!)
    return pick
  }

  /**
   * 响应 `capture.layer` 切换用户选中的层级：
   * 优先复用已记录的悬浮面板离线证据，其次处理卡片组层级或普通元素层级，并始终保留原固定层级链。
   *
   * @param id 目标层级的编号
   * @returns 对应层级的新采集结果与原完整层级链
   */
  function layer(id: string) {
    const remembered = recordedLayers.get(id)
    if (remembered && evidence.has(remembered)) return evidence.read(remembered).pick
    const layers = layerSets.get(id)
    if (!layers) throw Error('STALE_ELEMENT')
    const layout = indexed.group(id)
    if (layout) {
      const result = pickCards(layout)
      selected = layout.cards[0].deref()
      return { ...result, layers, layerId: id }
    }
    const el = indexed.lookup(id)
    if (!el) throw Error('STALE_ELEMENT')
    if (el.matches('html,body')) throw Error('STALE_ELEMENT')
    const { result } = capture(el, true)
    selected = el
    return { ...result, layers, layerId: id }
  }

  /**
   * 响应 `capture.resolve` 将本轮发现的元素编号分组解析并核验为可执行指纹：
   * 1. 若携带 `referenceId`，先校验参照节点或卡片组仍存活（否则抛 `STALE_REFERENCE`）；
   * 2. 先单独分流已取证的悬浮面板 ID 或本轮发现的展开浮层 ID；
   * 3. 若用户意图明确要求“扩大到整张卡片”，优先尝试围绕 `selectedLayerId` 执行 `expandCardGroup`；
   * 4. 其余常规分组交由 `resolveGroups` 逐项校验，并为全部产出补齐顶层跨 frame 作用域与层级链。
   *
   * @param groups 宿主提交的分组列表
   * @param intent 用户意图文本
   * @param selectedLayerId 可选的当前草稿层级编号
   * @param referenceId 可选的用户点选参照编号
   * @returns 已核验规则列表、未解析组名列表与问题原因
   */
  function resolve(
    groups: ElementGroup[],
    intent: string,
    selectedLayerId?: string,
    referenceId?: string,
    strategy?: AdviceStrategy | null,
  ) {
    if (referenceId) {
      const reference = indexed.group(referenceId)
      if (!(reference ? currentCards(reference, blocked) : indexed.lookupLayer(referenceId)))
        throw Error('STALE_REFERENCE')
    }
    const transient: ({ ids: string[] } & ReturnType<typeof capturePopup>)[] = []
    const unresolved: string[] = []
    const ordinary = groups.filter(({ ids, name }) => {
      if (ids.length !== 1) return true
      const [id] = ids
      if (evidence.has(id)) {
        try {
          const pick = evidence.read(id).pick as ReturnType<typeof capturePopup>
          transient.push({ ...pick, ids, name, intent: name })
        } catch {
          unresolved.push(name)
        }
        return false
      }
      const panel = discoveredPopups.get(id)?.deref()
      if (!panel) return true
      try {
        const popup = popupAt(panel)
        if (!popup || popup.panel !== panel) throw Error('STALE_ELEMENT')
        transient.push({ ...capturePopup(popup, panel), ids, name, intent: name })
      } catch {
        unresolved.push(name)
      }
      return false
    })
    const nodes = new Map<string, Element>()
    const layouts = new Map<string, CardGroup>()
    for (const { ids } of ordinary)
      for (const id of ids) {
        const layout = indexed.group(id)
        if (layout) layouts.set(id, layout)
        const node = indexed.lookup(id, true)
        if (node) nodes.set(id, node)
      }
    const anchor =
      groups.length === 1 && ordinary.length === 1 && selectedLayerId
        ? indexed.lookupLayer(selectedLayerId)
        : undefined
    // 若大模型输出了结构化策略（位置 / 前 N / 全部同类 / 文本条件 / 扩整卡），优先围绕样本锚点执行精确编译与核验
    const byStrategy =
      strategy && groups.length === 1 && ordinary.length === 1
        ? resolveStrategy(
            strategy,
            [
              ...(anchor ? [anchor] : []),
              ...ordinary[0].ids
                .map((id) => nodes.get(id))
                .filter((node): node is Element => !!node),
            ],
            ordinary[0].name.trim().slice(0, 120) || '目标',
            adapter,
            blocked,
          )
        : undefined
    const expanded =
      !byStrategy && anchor
        ? expandCardGroup(ordinary[0], intent, anchor, nodes, adapter, blocked)
        : undefined
    const result = byStrategy
      ? {
          picks: [{ ...byStrategy.pick, ids: ordinary[0].ids }],
          unresolved: [],
          issues: [],
        }
      : expanded
        ? { picks: [expanded.pick], unresolved: [], issues: [] }
        : resolveGroups(ordinary, intent, nodes, adapter, layouts, blocked)
    const current = binding()
    const picks = result.picks.map(({ layout, ...pick }) => {
      const first =
        byStrategy?.card ?? expanded?.card ?? layout?.cards[0].deref() ?? nodes.get(pick.ids[0])
      applyFrameScope(current, [pick.fingerprint, ...pick.candidates.map((c) => c.fingerprint)])
      if (!first) return pick
      const leaf =
        byStrategy && anchor && first.contains(anchor)
          ? anchor
          : expanded
            ? anchor
            : layout && layout.cards.length > 1
              ? first.parentElement!
              : first
      return { ...pick, ...levels(first, leaf, undefined, layout) }
    })
    return {
      ...result,
      picks: [...picks, ...transient],
      unresolved: [...result.unresolved, ...unresolved],
      issues: [
        ...(result.issues || []),
        ...unresolved.map((name) => ({ name, code: 'stale' as const })),
      ],
    }
  }

  /**
   * 响应 `capture.discover` 扫描当前文档的可选控件、语义区域、卡片组以及当前已展开的悬浮面板，
   * 合并去重后按用户意图执行 `shortlist` 预算截断。
   *
   * @param intent 用户意图文本
   * @param explore 是否开启二次探索模式
   * @param layerId 当前草稿的层级编号（用于返回 `selection` 定位提示）
   * @param referenceId 用户新点选的参照编号（用于返回 `reference` 定位提示）
   * @returns 本轮发现的元素列表、截断标志以及可选的 `selection`/`reference`
   */
  function discover(intent = '', explore = false, layerId?: string, referenceId?: string) {
    const result = indexed.discover(intent, explore, layerId, referenceId)
    const entries: DiscoveredElement[] = []
    const openPanels = declaredPanels(document)
    const hovered =
      (pointer && popupAt(pointer)) || (pointerControl && popupForTrigger(pointerControl, blocked))
    if (hovered) openPanels.add(hovered.panel)
    for (const panel of openPanels) {
      const popup = hovered?.panel === panel ? hovered : popupAt(panel)
      const bounds = popupBounds(panel)
      if (!popup || popup.panel !== panel || !bounds || popupBlocked(panel, blocked)) continue
      const { left, top, width, height } = bounds
      const rect = {
        x: Math.round(left),
        y: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
      }
      // 若普通区域发现已收录同一矩形的区域项，直接用带悬浮面板语义的条目覆盖它，避免重复编号
      const duplicate = result.elements.findIndex(
        (item) =>
          item.kind === 'region' &&
          item.rect.x === rect.x &&
          item.rect.y === rect.y &&
          item.rect.width === rect.width &&
          item.rect.height === rect.height,
      )
      const id = duplicate >= 0 ? result.elements[duplicate].id : indexed.remember(panel)
      const entry = {
        id,
        kind: 'region' as const,
        role: roleOf(panel).slice(0, 32),
        name: popupLabel(popup),
        region: '',
        context: '已展开的悬浮面板，包含内部控件',
        rect,
      }
      discoveredPopups.set(id, new WeakRef(panel))
      if (duplicate >= 0) result.elements[duplicate] = entry
      else entries.push(entry)
    }
    while (discoveredPopups.size > 128)
      discoveredPopups.delete(discoveredPopups.keys().next().value!)
    const elements = shortlist(
      [...result.elements, ...entries],
      intent,
      result.selection?.id,
      result.reference?.id,
    )
    return {
      ...result,
      elements,
      truncated: result.truncated || elements.length !== result.elements.length + entries.length,
    }
  }

  // 全局监听真实用户的 pointermove：
  // 1. 平时仅记录极轻量的“最近经过触发控件”线索（最多 4 个），不记录浏览路径，用于支撑随后移入悬停浮层时的关联判定；
  // 2. 点选模式下实时驱动蓝色悬停外框（依次考虑悬浮面板、卡片间隙、单个卡位、常规目标）。
  addEventListener(
    'pointermove',
    (event) => {
      if (!event.isTrusted) return
      const el = event.composedPath().find((node) => node instanceof Element)
      if (!el) return
      if (pointer !== el) {
        // 在已停留的触发控件上移动出去时，才记录本次悬停线索。
        // JS 可能在鼠标刚进入后才挂载悬浮面板，离开入口时再核实一次。
        if (!pointerControl && pointer?.isConnected) pointerControl = triggerForPointer(pointer)
        if (pointerControl) {
          recentTriggers.delete(pointerControl)
          recentTriggers.set(pointerControl, performance.now())
          if (recentTriggers.size > 4) recentTriggers.delete(recentTriggers.keys().next().value!)
        }
        pointer = el
        pointerControl = triggerForPointer(el)
        if (picking) hoveredPopup = popupAt(el)
      }
      if (!picking || hovered === el) return
      hovered = el
      if (blocked(el) || isSensitive(el) || el.closest('[inert]')) return hover()
      hover(cssPickTarget(el))
    },
    true,
  )

  /** 退出点选态并清除所有悬停临时状态与蓝色外框。 */
  function endPicking() {
    picking = false
    hovered = undefined
    hoveredPopup = undefined
    hover()
  }

  /** 点选失败时统一退出点选态、上报具体错误码并补发取消事件。 */
  function rejectPick(error: unknown) {
    endPicking()
    fail(error)
    send('capture.cancelled', {})
  }

  /**
   * 判定当前鼠标事件是否为“点选完成后的同位置双击第二击”：
   * 点选完成即立刻退出点选态；若用户习惯双击，浏览器会在 900ms 内、6px 半径内派发 `detail >= 2` 的后续点击，
   * 此处精准吞掉该余震以防穿透触发业务跳转，而不影响普通单击。
   *
   * @param event 非点选态收到的输入事件
   * @returns 是否应作为点选双击余震予以拦截
   */
  // 点选完成后，宿主会立刻同步所有文档。保留首击的短期位置，
  // 仅拦截浏览器确认的同位置连击，普通单击不受影响。
  function isFollowUpClick(event: Event) {
    if (!pickedClick || !event.isTrusted || !(event instanceof MouseEvent) || event.detail < 2)
      return false
    const { x, y, time } = pickedClick
    return (
      event.timeStamp - time < 900 &&
      Math.abs(event.clientX - x) <= 6 &&
      Math.abs(event.clientY - y) <= 6
    )
  }

  /**
   * 点选模式下的事件主处理流程（仅响应受信任用户事件，全面阻止事件穿透至业务网页）：
   * - `Escape`：取消点选；
   * - `F8`：采集当前指针悬停关联的悬浮面板外壳（即使触发器本身已被屏蔽，也可用来定位其未屏蔽的独立浮层）；
   * - `click` / `Enter` / `Space`：依次尝试悬浮面板 -> 卡片间隙 -> 卡位/区域/控件采集，成功后上报 `capture.picked`。
   *
   * @param event 捕获阶段拦截到的原生事件
   * @param leaf 事件路径中的最内层目标元素
   */
  function handlePick(event: Event, leaf: Element) {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.isTrusted) return
    if (event instanceof KeyboardEvent && event.key === 'Escape') {
      endPicking()
      send('capture.cancelled', {})
      return
    }
    const captureHover =
      event instanceof KeyboardEvent && event.type === 'keydown' && event.key === 'F8'
    const activateByKey =
      event instanceof KeyboardEvent &&
      event.type === 'keydown' &&
      ['Enter', ' '].includes(event.key)
    if (event.type !== 'click' && !activateByKey && !captureHover) return
    if (event instanceof MouseEvent) {
      pickedClick = { x: event.clientX, y: event.clientY, time: event.timeStamp }
    }
    try {
      if (captureHover && pointer) leaf = pointer
      if (captureHover && !leaf.isConnected) throw Error('POPUP_UNVERIFIED')
      if (isSensitive(leaf)) throw Error('SENSITIVE_CONTROL')
      const leafBlocked = blocked(leaf)
      if (leafBlocked && !captureHover) throw Error('OBSCURED_TARGET')
      if (captureHover) {
        // F8 采集悬停浮层：优先锁定关联浮层容器，否则锁定当前指针悬停元素，同样走 CSS-First 生成选择器并冻结局部 HTML
        const trigger = triggerForPointer(leaf)
        const popup = popupAt(leaf, true) || (trigger && popupForTrigger(trigger, blocked))
        const target = popup?.panel ?? cssPickTarget(leaf) ?? leaf
        const result = pickCssRule(target, adapter, binding())
        lastPickedContextHtml = result.pickedContextHtml
        endPicking()
        selected = target
        send('capture.picked', { ...result, ...levels(target, leaf) })
        return
      }
      const { target, result } = capture(leaf)
      endPicking()
      selected = target
      send('capture.picked', { ...result, ...levels(target, leaf) })
    } catch (error) {
      rejectPick(error)
    }
  }

  /** 全局捕获事件入口：点选态走 `handlePick`，非点选态仅抑制首击后的同位置双击余震。 */
  function handle(event: Event, child: Element) {
    if (picking) return handlePick(event, child)
    if (isFollowUpClick(event)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
  }

  return {
    discover,
    attested: evidence.read,
    /** 响应 `capture.hint` 在页面上以蓝色外框短暂标出某条候选编号对应的控件、卡片组或展开浮层。 */
    hint(id?: string) {
      if (picking) return
      const layout = id && indexed.group(id)
      const popup = id && discoveredPopups.get(id)?.deref()
      const node = layout
        ? currentCards(layout, blocked)
        : popup && visible(popup)
          ? popup
          : id
            ? indexed.lookup(id, true)
            : undefined
      hover(node, !!popup)
      if (id && !node) throw Error('STALE_ELEMENT')
    },
    /** 为 CSS 选择器 Agent 提取当前页面精简 DOM 树与点选瞬间冻结的局部 HTML 片段。 */
    selectorContext(layerId?: string) {
      const candidate = layerId ? indexed.lookup(layerId) : undefined
      const activeEl = candidate?.isConnected
        ? candidate
        : selected?.isConnected
          ? selected
          : undefined
      return {
        domTree: extractDomTree(document, activeEl),
        pickedContextHtml: lastPickedContextHtml,
      }
    },
    /** 单次校验 CSS 选择器语法并在当前页面跑一次实时命中统计（不做自动重试）。 */
    selectorTest(selector: string, textFilter?: TextFilter | null, intent?: string) {
      return testCssSelector(selector, textFilter, binding(), adapter, intent)
    },
    resolve,
    layer,
    /** 进入点选状态，清空上次选中记录与双击防穿透标记。 */
    pick() {
      selected = undefined
      pickedClick = undefined
      picking = true
    },
    cancel: endPicking,
    handle,
    picking: () => picking,
    selected: () => (selected?.isConnected ? selected : undefined),
  }
}
