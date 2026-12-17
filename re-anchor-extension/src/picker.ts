import {
  popupBounds,
  roleOf,
  visible,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { generate } from './locator'
import { clickable, interactive, isPageSurface, isSensitive } from './controls'
import { headingSelector, pointedHeading } from './headings'
import { pageElements } from './discovery'
import {
  captureCards,
  cardGap,
  cardLayers,
  currentCards,
  findCardSlot,
  type CardGroup,
} from './card-groups'
import { expandCardGroup, resolveGroups } from './resolve-groups'
import { semanticCandidate } from './semantic'
import { enrich } from './strategies'
import { areaAt, pickArea, isAreaContainer } from './regions'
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
import { scopedPosition } from './scoped-position'
import { shortlist, type DiscoveredElement, type ElementGroup, type Scope } from './wire'

type Send = (type: string, payload: unknown) => void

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

function layerName(el: Element) {
  const label = layerLabels.find(([selector]) => el.matches(selector))?.[1] ?? el.localName
  const { width, height } = el.getBoundingClientRect()
  return label + ' · ' + Math.round(width) + '×' + Math.round(height)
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

function applyFrameScope(scope: Scope, fingerprints: FingerprintV1[]) {
  if (!scope.roots.length) return
  for (const fp of new Set(fingerprints)) {
    fp.scope = { ...scope, roots: [...scope.roots, ...fp.scope.roots] }
  }
}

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
  const layerSets = new Map<string, { id: string; name: string }[]>()
  const evidence = popupEvidence(epoch, adapter, policyBlocked)
  const recordedLayers = new Map<string, string>()
  const discoveredPopups = new Map<string, WeakRef<Element>>()
  let selected: Element | undefined
  let picking = false
  let pickedClick: { x: number; y: number; time: number } | undefined
  let hovered: Element | undefined
  let pointer: Element | undefined
  let hoveredPopup: PopupSelection | undefined
  let pointerControl: Element | null = null
  const recentTriggers = new Map<Element, number>()
  function fail(error: unknown) {
    send('capture.error', { reason: error instanceof Error ? error.message : 'CAPTURE_FAILED' })
  }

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
  function binding() {
    const current = scope()
    if (!current) throw Error('ROOT_UNAVAILABLE')
    return current
  }
  function pickCards(layout: CardGroup) {
    const result = captureCards(layout, layout.fingerprint.intent, adapter, blocked)
    applyFrameScope(binding(), [result.fingerprint])
    return result
  }
  function capture(leaf: Element, exact = false) {
    const current = binding()
    const slot = findCardSlot(leaf, blocked, exact)
    if (slot) {
      try {
        return { target: slot.card, result: pickCards(slot.group), layout: slot.group }
      } catch (error) {
        if (!(error instanceof Error) || !['STALE_ELEMENT', 'UNVERIFIED'].includes(error.message))
          throw error
      }
    }
    const target = exact ? leaf : pickTarget(leaf)
    if (!target || !visible(target) || target.closest('[inert]')) throw Error('OBSCURED_TARGET')
    const result = pickArea(target, adapter, true, target === leaf) ?? pickControl(target, adapter)
    if (isAreaContainer(target) && Array.from(target.querySelectorAll('*')).some(blocked)) {
      // 此层只能用于回到尚可选择的子层，不能把已屏蔽的后代并入新规则。
      applyFrameScope(current, [result.fingerprint])
      return {
        target,
        result: {
          ...result,
          candidates: [],
          clarification: { kind: 'ambiguous' as const },
          summary: '此区域包含已屏蔽的内容，请选择更小范围。',
        },
      }
    }
    applyFrameScope(current, [result.fingerprint, ...result.candidates.map((c) => c.fingerprint)])
    return { target, result }
  }

  function popupAt(leaf: Element, strict = false) {
    const now = performance.now()
    const triggers = Array.from(recentTriggers)
      .filter(([, at]) => now - at < 3000)
      .map(([el]) => el)
    if (hoveredPopup?.panel.contains(leaf)) triggers.push(hoveredPopup.trigger)
    return findPopup(leaf, blocked, triggers, strict)
  }

  function popupTarget(leaf: Element, popup: PopupSelection) {
    const control = leaf.closest(interactive)
    return control && popup.panel.contains(control) ? control : popup.panel
  }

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
    const popup = popupAt(el, true)
    if (popup) return capturePopup(popup, el)
    if (isPageSurface(el)) throw Error('STALE_ELEMENT')
    const { result } = capture(el, true)
    selected = el
    return { ...result, layers, layerId: id }
  }
  function resolve(
    groups: ElementGroup[],
    intent: string,
    selectedLayerId?: string,
    referenceId?: string,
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
    const expanded = anchor
      ? expandCardGroup(ordinary[0], intent, anchor, nodes, adapter, blocked)
      : undefined
    const result = expanded
      ? { picks: [expanded.pick], unresolved: [], issues: [] }
      : resolveGroups(ordinary, intent, nodes, adapter, layouts, blocked)
    const current = binding()
    const picks = result.picks.map(({ layout, ...pick }) => {
      const first = expanded?.card ?? layout?.cards[0].deref() ?? nodes.get(pick.ids[0])
      applyFrameScope(current, [pick.fingerprint, ...pick.candidates.map((c) => c.fingerprint)])
      if (!first) return pick
      const leaf = expanded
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
      if (!picking || (hovered === el && (hoveredPopup || el.childElementCount < 5))) return
      hovered = el
      if (blocked(el) || isSensitive(el) || el.closest('[inert]')) return hover()
      if (hoveredPopup) {
        const target = popupTarget(el, hoveredPopup)
        return hover(popupBlocked(target, blocked) ? undefined : target, true)
      }
      const gap = cardGap(el, event, blocked)
      if (gap === null) return hover()
      hover(gap?.nodes ?? findCardSlot(el, blocked)?.card ?? pickTarget(el))
    },
    true,
  )
  function endPicking() {
    picking = false
    hovered = undefined
    hoveredPopup = undefined
    hover()
  }

  function rejectPick(error: unknown) {
    endPicking()
    fail(error)
    send('capture.cancelled', {})
  }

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
      const trigger = captureHover && triggerForPointer(leaf)
      // F8 selects the linked panel. A masked trigger can identify it without becoming a target.
      const popup =
        (!leafBlocked && popupAt(leaf, true)) || (trigger && popupForTrigger(trigger, blocked))
      if (popup) {
        const target = captureHover ? popup.panel : popupTarget(leaf, popup)
        const pick = capturePopup(popup, target)
        endPicking()
        selected = target
        send('capture.picked', pick)
        return
      }
      if (captureHover) throw Error(leafBlocked ? 'OBSCURED_TARGET' : 'POPUP_UNVERIFIED')
      const gap = event instanceof MouseEvent ? cardGap(leaf, event, blocked) : undefined
      if (gap === null) throw Error('OBSCURED_TARGET')
      const { target, result, layout } = gap
        ? { target: gap.nodes[0], result: pickCards(gap.group), layout: gap.group }
        : capture(leaf)
      endPicking()
      selected = target
      send('capture.picked', { ...result, ...levels(target, leaf, undefined, layout) })
    } catch (error) {
      rejectPick(error)
    }
  }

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
    resolve,
    layer,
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
