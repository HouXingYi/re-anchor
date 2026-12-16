import { visible, type FingerprintV1, type LocalRootAdapter } from '@re-anchor/matcher'
import { suggestAppearance } from './opportunity'
import { generate } from './locator'
import { clickable, isPageSurface, isSensitive } from './controls'
import { headingSelector, pointedHeading } from './headings'
import { pageElements } from './discovery'
import { currentCards, type CardGroup } from './card-groups'
import { resolveGroups } from './resolve-groups'
import { semanticCandidate } from './semantic'
import { enrich } from './strategies'
import { areaAt, pickArea } from './regions'
import type { ElementGroup, Scope } from './wire'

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
  const fingerprint = candidates[0]?.fingerprint ?? result.fingerprint
  if (candidates.some((c) => c.fingerprint.target.cardinality === 'one')) {
    return { ...result, candidates, fingerprint, intent: fingerprint.intent }
  }
  // 没有已验证候选时，主指纹仅保留为本地澄清线索，不能作为已选方案。
  const intent = candidates.length ? '确认整组控件的定位范围' : '确认要定位的页面控件'
  if (!candidates.length) fingerprint.intent = intent
  return {
    intent,
    fingerprint,
    candidates,
    clarification: { kind: 'ambiguous' as const },
    summary: candidates.length
      ? '当前只能核实整组，若只需一个请缩小范围。'
      : '当前证据不够区分控件，请补充范围或重新点选。',
  }
}

function capture(el: Element, scope: Scope, adapter: LocalRootAdapter) {
  const result = pickArea(el, adapter, true) ?? pickControl(el, adapter)
  applyFrameScope(scope, [result.fingerprint, ...result.candidates.map((c) => c.fingerprint)])
  return result
}

export function picker(
  epoch: string,
  send: Send,
  scope: () => Scope | undefined,
  hover: (el?: Element | Element[]) => void,
  adapter: LocalRootAdapter,
  blocked: (el: Element) => boolean,
) {
  const indexed = pageElements(epoch, blocked)
  const layerSets = new Map<string, { id: string; name: string }[]>()
  let selected: Element | undefined
  let picking = false
  let pickedClick: { x: number; y: number; time: number } | undefined
  let hovered: Element | undefined
  function fail(error: unknown) {
    send('capture.error', { reason: error instanceof Error ? error.message : 'CAPTURE_FAILED' })
  }

  // 一次点选产生一条固定链。切到上层后仍能回到当初点中的子层，不重新推测最小元素。
  function levels(target: Element, leaf: Element = target) {
    const layers: { id: string; name: string }[] = []
    let layerId: string | undefined
    for (
      let el: Element | null = leaf;
      el && !el.matches('html,body') && layers.length < 20;
      el = el.parentElement
    ) {
      if (
        !(el instanceof HTMLElement) ||
        !visible(el) ||
        isPageSurface(el) ||
        blocked(el) ||
        isSensitive(el)
      )
        continue
      const id = indexed.remember(el)
      if (el === target) layerId = id
      layers.push({ id, name: layerName(el) })
      layerSets.set(id, layers)
      if (layerSets.size > 1200) layerSets.delete(layerSets.keys().next().value!)
    }
    return { layers, layerId }
  }
  function binding() {
    const current = scope()
    if (!current) throw Error('ROOT_UNAVAILABLE')
    return current
  }
  function layer(id: string) {
    const el = indexed.lookup(id)
    const layers = layerSets.get(id)
    if (!el || !layers || isPageSurface(el)) throw Error('STALE_ELEMENT')
    const result = capture(el, binding(), adapter)
    selected = el
    return { ...result, appearance: suggestAppearance(el), layers, layerId: id }
  }
  function resolve(groups: ElementGroup[], intent: string) {
    const nodes = new Map<string, Element>()
    const layouts = new Map<string, CardGroup>()
    for (const { ids } of groups)
      for (const id of ids) {
        const layout = indexed.group(id)
        if (layout) layouts.set(id, layout)
        const node = indexed.lookup(id, true)
        if (node) nodes.set(id, node)
      }
    const result = resolveGroups(groups, intent, nodes, adapter, layouts, blocked)
    const current = binding()
    const picks = result.picks.map((pick) => {
      const first = nodes.get(pick.ids[0])
      applyFrameScope(current, [pick.fingerprint, ...pick.candidates.map((c) => c.fingerprint)])
      return first ? { ...pick, ...levels(first) } : pick
    })
    return { ...result, picks }
  }
  addEventListener(
    'pointermove',
    (event) => {
      if (picking) {
        const el = event.composedPath().find((node) => node instanceof Element)
        if (el && hovered !== el) {
          hovered = el
          hover(blocked(el) ? undefined : pickTarget(el))
        }
      }
    },
    true,
  )
  function endPicking() {
    picking = false
    hovered = undefined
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
    const activateByKey =
      event instanceof KeyboardEvent &&
      event.type === 'keydown' &&
      ['Enter', ' '].includes(event.key)
    if (event.type !== 'click' && !activateByKey) return
    if (event instanceof MouseEvent) {
      pickedClick = { x: event.clientX, y: event.clientY, time: event.timeStamp }
    }
    try {
      const el = pickTarget(leaf)
      if (!el) throw Error('OBSCURED_TARGET')
      if (isSensitive(leaf)) throw Error('SENSITIVE_CONTROL')
      const result = capture(el, binding(), adapter)
      endPicking()
      selected = el
      send('capture.picked', { ...result, appearance: suggestAppearance(el), ...levels(el, leaf) })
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
    discover: indexed.discover,
    hint(id?: string) {
      if (picking) return
      const layout = id && indexed.group(id)
      const node = layout
        ? currentCards(layout, blocked)
        : id
          ? indexed.lookup(id, true)
          : undefined
      hover(node)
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
