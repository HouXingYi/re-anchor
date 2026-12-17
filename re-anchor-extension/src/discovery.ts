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
import { addStructure } from './structure'
import { isAreaContainer, regionLabel } from './regions'
import { currentCards, type CardGroup } from './card-groups'
import { documentPrefix, elementLimit, shortlist, type DiscoveredElement } from './wire'

const region = landmarkSelector + ',main,table,[role=dialog]'
const row = 'tr,li,[role=row],[role=listitem],.row'
const standard = [interactive, customControl, region].join(',')
const discoverable = [standard, primaryHeading].join(',')
const maxVisited = 24000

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

function title(el: Element, fallback = el.localName) {
  const label = el.getAttribute('aria-label')?.trim()
  if (label) return safeText(label)
  const heading = el.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6,[role=heading]')
  if (heading && visible(heading) && !isSensitive(heading) && heading.innerText?.trim())
    return safeText(heading.innerText)
  return labels.get(roleOf(el)) ?? safeText(fallback)
}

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

/** 只在显式请求时扫描。实验室也在真实文档上调用，不在网页中写入标记或暴露节点。 */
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
  function candidate(layer?: Element | CardGroup) {
    if (!layer) return
    if (layer instanceof Element) return hierarchy.find(({ id }) => nodes.get(id) === layer)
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

/** AI 等待期间不按顺序重新找节点。替换原节点、改变所属行或改变语义时拒绝沿用旧编号。 */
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
  function register(value: Entry) {
    const id = prefix + (++sequence).toString(36)
    registry.set(id, value)
    if (registry.size > elementLimit * 5) registry.delete(registry.keys().next().value!)
    return id
  }
  function layerLabel(el: Element) {
    return safeText(
      el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent?.slice(0, 180) ||
        '',
    )
  }
  function remember(el: Element, evidence?: DiscoveredElement) {
    return register({
      ref: new WeakRef(el),
      evidence,
      ownerRow: evidence && ownerRow(el),
      layerLabel: evidence ? undefined : layerLabel(el),
      layerHref: evidence ? undefined : el.getAttribute('href'),
    })
  }
  function rememberGroup(group: CardGroup) {
    return register({ group })
  }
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
