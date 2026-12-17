import {
  accessibleName,
  type DomRoot,
  type FingerprintV1,
  type Feature,
  visible,
} from '@re-anchor/matcher'
import { simpleClass, stableId } from './anchors'
import { safeText } from './controls'
import { navigationSelector } from './landmarks'
import type { Candidate } from './strategies'

const landmark =
  navigationSelector + ',header,footer,main,section,aside,ul,ol,[role=feed],[role=list]'
const media = 'img,picture,video,canvas'

function coverTitle(value?: string | null) {
  const text = safeText(value || '')
  if (!text || text.includes('[脱敏]')) return
  if (
    /^\s*(?:[\d.,:：\s万亿+]|次|人|播放|弹幕)+$|(?:播放|弹幕|点赞)\s*[:：]?\s*[\d.]+|\d+:\d{2}(?:\s|$)/.test(
      text,
    )
  )
    return
  return text
}

// 封面的播放计数与悬停操作不是标题。无标题时保留稳定的控件类型。
export function mediaLabel(el: Element) {
  if (!el.querySelector(media)) return
  return (
    coverTitle(el.getAttribute('aria-label')) ||
    coverTitle(el.getAttribute('title')) ||
    coverTitle(el.querySelector('img')?.getAttribute('alt')) ||
    '封面链接'
  )
}

/** 同一卡片内同址的唯一标题只作为阅读提示，不参与定位，也不使用页面全局匹配。 */
function titleInCard(element: Element, card: string, path: string) {
  const titles = element.closest(card)?.querySelectorAll('a' + path + ':not(:has(' + media + '))')
  if (!titles || titles.length !== 1 || !visible(titles[0])) return
  return coverTitle(accessibleName(titles[0]))
}
const privatePath =
  /(?:secret|token|password|passwd|auth|oauth|session|signature|accesskey|credential|private|nonce|account|ticket|reset|verify|callback|signed|api[-_]?key|(?:^|\/)(?:key|sign|sig|user|profile)(?:\/|$))/i

/** 只接受能直接用于 CSS 字符串的公开路径。绝不拼接查询参数、片段或用户凭证。 */
export function publicDestination(element: Element) {
  const href = element.getAttribute('href')?.trim()
  if (!href) return
  const [path] = href.split(/[?#]/, 1)
  if (!path || path.length > 180 || privatePath.test(path)) return
  if (!/^(?:(?:https?:)?\/\/[a-z0-9.-]+(?::\d{1,5})?)?[a-z0-9_~./-]*$/i.test(path)) return
  if (path.includes('@') || /[a-z0-9_-]{32,}|\d{6,}/i.test(path)) return
  if (href !== path && (path === '/' || path === '.' || path === './')) return
  let url: URL
  try {
    url = new URL(path, document.baseURI)
  } catch {
    return
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  // 保留路径边界，避免把 /video/A 匹配到 /video/AB。
  return ':is([href="' + path + '"],[href^="' + path + '?"],[href^="' + path + '#"])'
}

const trackingParameter = /^(?:utm_[a-z_]+|spm(?:_id(?:_from)?)?|vd_source|gclid|fbclid)$/i

function publicLinkKey(link: Element) {
  if (!publicDestination(link)) return
  const url = new URL(link.getAttribute('href')!.trim(), link.ownerDocument.baseURI)
  for (const name of [...url.searchParams.keys()]) {
    if (trackingParameter.test(name)) url.searchParams.delete(name)
  }
  url.searchParams.sort()
  return url.href
}

export function samePublicDestination(left: Element, right: Element) {
  const destination = publicLinkKey(left)
  return destination !== undefined && destination === publicLinkKey(right)
}

function nearestRegion(element: Element) {
  const root = element.getRootNode() as DomRoot
  for (
    let parent = element.parentElement;
    parent && !parent.matches('html,body');
    parent = parent.parentElement
  ) {
    const tag = CSS.escape(parent.localName)
    const selectors: string[] = []
    if (parent.matches(landmark)) selectors.push(tag)
    const cls = simpleClass(parent)
    if (cls && !privatePath.test(cls)) selectors.push(tag + '.' + CSS.escape(cls))
    if (stableId(parent.id) && !privatePath.test(parent.id))
      selectors.push('#' + CSS.escape(parent.id))
    for (const css of selectors) {
      if (root.querySelectorAll(css).length === 1 && visible(parent)) return css
    }
  }
}

export function linkShape(element: Element) {
  const tag = CSS.escape(element.localName)
  const base = element.matches('a[href]') ? 'a[href]' : tag + '[role="link"]'
  const className = simpleClass(element)
  const visual = !!element.querySelector(media)
  const heading = element.parentElement?.closest('h1,h2,h3,h4,h5,h6,[role=heading]')
  let family = base
  if (className && !privatePath.test(className)) family += '.' + CSS.escape(className)
  if (visual) family += ':has(' + media + ')'
  else if (heading) family = CSS.escape(heading.localName) + ' ' + family
  else family += ':not(:has(' + media + '))'
  return { family, visual, structured: Boolean(heading || visual || className) }
}

function linkFamily(element: Element, area?: string) {
  const shape = linkShape(element)
  // 同一个卡片中的封面与标题经常跳转到同一地址。用控件结构与局部容器区分，
  // 不依赖列表顺序、播放计数和鼠标悬停时出现的文案。
  let card: string | undefined
  for (
    let parent = element.parentElement;
    parent && !parent.matches('html,body');
    parent = parent.parentElement
  ) {
    if (area && parent.matches(area)) break
    const cls = simpleClass(parent)
    if (!parent.matches('article,li,[role=listitem]') && (!cls || privatePath.test(cls))) continue
    const selector =
      CSS.escape(parent.localName) + (cls && !privatePath.test(cls) ? '.' + CSS.escape(cls) : '')
    if (
      parent.parentElement &&
      parent.parentElement.querySelectorAll(':scope > ' + selector).length > 1
    ) {
      card = selector
      break
    }
  }
  return { ...shape, card, structured: Boolean(card || shape.structured) }
}

function setTarget(element: Element, fp: FingerprintV1, css: string, label?: string) {
  const self: Feature = { kind: 'self', css }
  fp.target.css = [[fp.region?.css, css].filter(Boolean).join(' ')]
  fp.target.must.push(self, { kind: 'visible', equals: true })
  if (label) fp.target.must.push({ kind: 'name', equals: label })
  fp.target.signals = [
    { ...self, weight: 3 },
    { kind: 'tag', equals: element.localName, weight: 2 },
  ]
}

export function linkCandidates(element: Element, base: FingerprintV1, label: string): Candidate[] {
  const one = structuredClone(base)
  const area = base.region?.css ?? (!base.units ? nearestRegion(element) : undefined)
  if (area) {
    one.region = { css: area, cardinality: 'one' }
    one.verify.ready = 'regionVisible'
  }
  const { family, card, visual, structured } = linkFamily(element, area)
  const path = publicDestination(element)
  const safeLabel =
    label && !label.includes('[脱敏]') && label !== '封面链接' && label === accessibleName(element)
      ? label
      : undefined
  const root = element.getRootNode() as DomRoot
  const region = area ? root.querySelector(area)! : root
  const selector = family + (path || '')
  const alternatives = region.querySelectorAll(selector)
  // 查询串可能才是视频 / 文章标识。不能仅凭去掉参数后的公共路径锁定对象。
  const queryIdentifiesItem =
    /[?&](?:v|id|bvid|oid|article|aid|vid|uid|target|url|key|video)=/i.test(
      element.getAttribute('href') || '',
    )
  const distinguishByName =
    !path || queryIdentifiesItem || [...alternatives].some((el) => el !== element && visible(el))
  const candidates: Candidate[] = []

  if (visual) {
    const nearby =
      card && path && !queryIdentifiesItem ? titleInCard(element, card, path) : undefined
    const title = nearby || (label === '封面链接' ? undefined : label)
    one.intent =
      '定位' + (base.identity ? '指定行的' : '') + '封面链接' + (title ? '「' + title + '」' : '')
  }

  const id =
    stableId(element.id) && !privatePath.test(element.id) ? '#' + CSS.escape(element.id) : ''
  if ((!distinguishByName && path) || safeLabel || base.identity || id) {
    setTarget(
      element,
      one,
      selector + (distinguishByName && !safeLabel ? id : ''),
      distinguishByName ? safeLabel : undefined,
    )
    candidates.push({
      name: visual ? '指定封面链接' : '指定页面链接',
      explanation: path
        ? '按当前区域、公开链接路径和控件结构定位，忽略跟踪参数。'
        : '在区域内核对控件形态与可访问名称。',
      fingerprint: one,
    })
  }

  const group = structuredClone(base)
  delete group.identity
  if (area) group.region = { css: area, cardinality: 'one' }
  const noun = visual ? '封面链接' : '同类链接'
  group.intent = '当前区域的' + noun + '，包含新增项'
  group.target.cardinality = group.units ? 'onePerUnit' : 'many'
  group.verify = {
    ready: area ? 'regionVisible' : 'documentReady',
    empty: 'reject',
    coverage: group.units ? 'eachUnit' : 'target',
  }
  let groupSelector = structured ? [card, family].filter(Boolean).join(' ') : selector
  // 当每个导航项都有相同的直接包装层，限定两段父子关系，不把展开菜单的同名项混进来。
  if (
    area &&
    card &&
    element.parentElement?.matches(card) &&
    element.parentElement.parentElement === region
  ) {
    groupSelector = ':is(' + area + ' > ' + card + ') > ' + family
  }
  if (!group.units) {
    // 当多个相邻分区没有可区分的锚点时，向上找到的唯一祖先可能涵盖它们全部。
    // 拒绝跨分区给出整组选项，不能只用匹配数量猜测用户想要哪一组。
    const container = (link: Element) =>
      card ? link.closest(card)?.parentElement : (link.closest(landmark) ?? link.parentElement)
    const expected = container(element)
    for (const peer of region.querySelectorAll(groupSelector)) {
      if (container(peer) !== expected && visible(peer)) return candidates
    }
  }
  setTarget(element, group, groupSelector, structured ? undefined : safeLabel)
  candidates.push({
    name: '同区' + noun,
    explanation: group.units
      ? '按当前行逐一核对相同位置的链接。'
      : '匹配当前区域相同结构的链接，包含新增项，不锁定某个列表位置。',
    fingerprint: group,
  })
  return candidates
}
