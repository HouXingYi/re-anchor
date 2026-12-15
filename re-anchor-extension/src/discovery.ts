import { accessibleName, roleOf, visible } from '@re-anchor/matcher'
import { customControl, interactive, isSensitive, safeText } from './controls'
import { documentPrefix, elementLimit, shortlist, type DiscoveredElement } from './wire'

const region =
  'section,header,main,nav,aside,table,article,footer,[role=region],[role=group],[role=toolbar],[role=dialog]'
const row = 'tr,li,[role=row],[role=listitem],.row'
const discoverable = [interactive, customControl, region].join(',')
const maxVisited = 24000

function title(el: Element) {
  return safeText(
    el.getAttribute('aria-label') ||
      el.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]')?.textContent ||
      el.localName,
  )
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
      accessibleName(el),
  )
}

function describeElement(el: Element, id: string): DiscoveredElement {
  const bounds = el.getBoundingClientRect()
  const context = el.closest<HTMLElement>(row) ?? (el.matches(region) ? el : el.parentElement)
  return {
    id,
    role: roleOf(el).slice(0, 32),
    name: elementName(el),
    region: surroundings(el),
    context: safeText(context instanceof HTMLElement ? context.innerText : el.textContent || ''),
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
) {
  const elements: DiscoveredElement[] = []
  const nodes = new Map<string, Element>()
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
        !el.matches(discoverable) ||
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
      const id = 'n' + (elements.length + 1)
      elements.push(describeElement(el, id))
      nodes.set(id, el)
    }
  }
  visit(root)
  const retained = shortlist(elements, intent)
  if (retained.length === elements.length) return { elements, nodes, truncated }
  return {
    elements: retained,
    nodes: new Map(retained.map((item) => [item.id, nodes.get(item.id)!])),
    truncated: true,
  }
}

/** AI 等待期间不按顺序重新找节点。替换原节点、改变所属行或改变语义时拒绝沿用旧编号。 */
export function pageElements(epoch: string, blocked: (el: Element) => boolean) {
  const prefix = documentPrefix(epoch)
  let sequence = 0
  const registry = new Map<string, { ref: WeakRef<Element>; evidence?: DiscoveredElement }>()
  function remember(el: Element, evidence?: DiscoveredElement) {
    const id = prefix + (++sequence).toString(36)
    registry.set(id, { ref: new WeakRef(el), evidence })
    if (registry.size > elementLimit * 5) registry.delete(registry.keys().next().value!)
    return id
  }
  function lookup(id: string, discovered = false) {
    const stored = registry.get(id)
    const el = stored?.ref.deref()
    if (!el || !visible(el) || isSensitive(el) || blocked(el)) return
    if (discovered) {
      const previous = stored?.evidence
      if (!previous) return
      const actual = describeElement(el, id)
      if (
        previous.name !== actual.name ||
        previous.role !== actual.role ||
        previous.region !== actual.region ||
        (el.closest(row) && previous.context !== actual.context)
      )
        return
    }
    return el
  }
  function discover(intent = '') {
    const { elements, nodes, truncated } = indexElements(document, blocked, intent)
    for (const item of elements) item.id = remember(nodes.get(item.id)!, item)
    return { elements, truncated }
  }
  return { remember, lookup, discover }
}
