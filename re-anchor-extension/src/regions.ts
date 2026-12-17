import {
  matchesFeature,
  roleOf,
  resolveRegion,
  visible,
  type DomRoot,
  type Feature,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { attr, simpleClass, stableId, shadowPath } from './anchors'
import { interactive, isSensitive, isPageSurface, safeText } from './controls'
import { agrees, type Candidate } from './strategies'
import { moduleHeading, belongsToHeading } from './headings'
import { landmarkSelector, navigationSelector as navigation } from './landmarks'

const containers = landmarkSelector + ',div,ul,ol'
const link = ':is(a[href],[role=link])'
const legacyEntry = link + ',button,[role=button],[role=menuitem],[role=tab]'
const standardEntry =
  ':is(' +
  interactive +
  ',[role=checkbox],[role=switch],[onclick],[data-action],[data-command],[tabindex="0"]):not(input[type=file],input[type=hidden],[hidden])'
const entry = standardEntry + ',div[title]:has(svg),span[title]:has(svg)'
// 采集和实时匹配使用同一条保护条件。只有不占布局的文件输入框可以忽略。
export const protectedControls: Feature = {
  kind: 'any',
  conditions: [
    {
      kind: 'descendant',
      css: 'input[type=password],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^="cc-"]',
    },
    { kind: 'layoutDescendant', css: 'input[type=file]' },
  ],
}
const privateId =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

// 排除单张 slide、可移动轨道和普通滑杆。轮播标识还要有多幅媒体，或媒体与切换控件。
const carouselRoot = /(?:^|[\s_-])(?:carousel|swiper|slideshow|slider|rotator)(?:$|\s)/i
const carouselRole = /^(?:carousel|slideshow|轮播图?|幻灯片)$/i
export function isCarousel(el: Element) {
  const role = el.getAttribute('aria-roledescription') || ''
  if (carouselRole.test(role)) return true
  if (
    !carouselRoot.test([el.localName, el.id, el.className].join(' ')) ||
    el.matches('[role=slider]')
  )
    return false
  const media = el.querySelectorAll('img,video,[role=img]')
  return media.length > 1 || (media.length === 1 && !!el.querySelector('button,[role=button]'))
}

function localSelectors(el: Element) {
  const tag = CSS.escape(el.localName)
  const options: string[] = []
  const role = el.getAttribute('role')
  if (role && /^[a-z-]+$/.test(role) && el.matches(landmarkSelector))
    options.push(tag + '[role="' + role + '"]')
  if (stableId(el.id) && !privateId.test(el.id)) options.push('#' + CSS.escape(el.id))
  const label = el.getAttribute('aria-label')
  const description = el.getAttribute('aria-roledescription')
  if (description && carouselRole.test(description))
    options.push(tag + attr('aria-roledescription', description))
  if (
    label &&
    label.length <= 64 &&
    !privateId.test(label) &&
    safeText(label) === label &&
    !isCarousel(el)
  )
    options.push(tag + attr('aria-label', label))
  if (el.localName.includes('-') && !privateId.test(tag)) options.push(tag)
  const cls = simpleClass(el)
  if (cls && !privateId.test(cls)) options.push(tag + '.' + CSS.escape(cls))
  if (el.matches('nav,section,header,footer,aside,ul,ol,article')) options.push(tag)
  return options
}

/** 只使用结构与语义锚点。多个区域拥有相同 class 时，尝试用近邻父级区分。 */
function regionSelector(el: Element) {
  const root = el.getRootNode() as DomRoot
  const options = localSelectors(el)
  const unique = (css: string) => root.querySelectorAll(css).length === 1 && el.matches(css)
  for (const css of options) if (unique(css)) return { css, unique: true }
  // 无角色、无稳定 id 的标签栏也能通过一组同级标签定位，禁止借用标签文案或顺序。
  if (el.querySelector(':scope > [role=tab] ~ [role=tab]')) {
    const tabs = CSS.escape(el.localName) + ':has(> [role=tab] ~ [role=tab])'
    if (unique(tabs)) return { css: tabs, unique: true }
    options.push(tabs)
  }
  if (!options.length) options.push(CSS.escape(el.localName))
  for (
    let parent = el.parentElement, depth = 0;
    parent && depth < 3 && !parent.matches('html,body');
    parent = parent.parentElement, depth++
  ) {
    for (const ancestor of localSelectors(parent)) {
      for (const selector of options) {
        const scoped = ancestor + ' ' + selector
        if (unique(scoped)) return { css: scoped, unique: true }
      }
    }
  }
  return { css: options[0], unique: false }
}

export function isAreaRule(fp: FingerprintV1) {
  return (
    fp.target.cardinality === 'one' &&
    fp.target.must.some(
      (f) => f.kind === 'descendant' && [entry, standardEntry, legacyEntry].includes(f.css),
    )
  )
}

export function isAreaContainer(el: Element) {
  return (
    !el.matches(interactive) &&
    (el.matches(containers) || el.localName.includes('-')) &&
    !!el.querySelector(entry)
  )
}

/** 手点空白时优先选同尺寸的语义栏，不能把工具栏内的一小组按钮扩成整个栏。 */
function equivalentLandmark(clicked: Element) {
  const parent = clicked.parentElement?.closest(navigation)
  if (!parent || !visible(parent) || isPageSurface(parent)) return
  const inner = clicked.getBoundingClientRect()
  const outer = parent.getBoundingClientRect()
  if (
    Math.abs(inner.x - outer.x) > 1 ||
    Math.abs(inner.y - outer.y) > 1 ||
    Math.abs(inner.width - outer.width) > 1 ||
    Math.abs(inner.height - outer.height) > 1
  )
    return
  for (const control of parent.querySelectorAll(entry))
    if (!clicked.contains(control) && visible(control)) return
  return parent
}

/** 标题栏本身常只带一个“更多”链接。优先选择同时含标题与内容的本级模块。 */
export function areaAt(clicked: Element, exact = false) {
  if (clicked.matches(interactive)) return
  const isContainer = isAreaContainer(clicked)
  if (isContainer && (clicked.matches(navigation) || isCarousel(clicked)))
    return { el: clicked, heading: undefined }
  if (isContainer && !exact) {
    const landmark = equivalentLandmark(clicked)
    if (landmark) return { el: landmark, heading: undefined }
  }
  for (
    let el: Element | null = clicked, depth = 0;
    el && depth <= (exact ? 0 : 5) && !el.matches('html,body,main');
    el = el.parentElement, depth++
  ) {
    if (!isAreaContainer(el)) continue
    const heading = moduleHeading(el)
    if (!heading || (!isContainer && !heading.branch.contains(clicked))) continue
    if (!belongsToHeading(clicked, el, heading.branch)) continue
    const controls = el.querySelectorAll(entry)
    if (controls.length < 2 || ![...controls].some((control) => !heading.branch.contains(control)))
      continue
    return { el, heading: { css: heading.css, equals: heading.equals } }
  }
  if (isContainer) return { el: clicked, heading: undefined }
}

/** 发现与回查使用同一标题。轮播当前图片的标题会随时间变化，不作为区域身份。 */
export function regionLabel(el: Element) {
  if (isCarousel(el)) return '轮播图'
  if (
    !el.matches(landmarkSelector) ||
    (el.matches('article,section,[role=region],[role=group]') && !el.hasAttribute('aria-label'))
  )
    return areaAt(el, true)?.heading?.equals
}

/** 用户点选时提供整区和区内链接两种范围。 */
export function pickArea(
  clicked: Element,
  adapter: LocalRootAdapter,
  exact = false,
  direct = false,
) {
  const selected = areaAt(clicked, exact)
  if (!selected) return
  const { el, heading } = selected
  if (isPageSurface(el)) throw Error('OBSCURED_TARGET')
  if (isSensitive(el) || matchesFeature(el, protectedControls, el)) throw Error('SENSITIVE_CONTROL')
  const controls = [...el.querySelectorAll(entry)].filter(visible)
  if (controls.some(isSensitive)) throw Error('SENSITIVE_CONTROL')
  if (
    (!direct || !controls.length) &&
    controls.length < 2 &&
    !el.matches(navigation) &&
    !isCarousel(el)
  )
    return
  const links = controls.filter((node) => node.matches(link) && roleOf(node) === 'link')
  const { css, unique } = regionSelector(el)
  const region = { css, cardinality: 'one' as const, ...(heading && { heading }) }
  const matched = resolveRegion(el.getRootNode() as DomRoot, region)
  const resolved = 'area' in matched && matched.area === el && (unique || !!heading)
  const name = areaName(el, !!heading, links.length)
  const area: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: '定位整个' + name,
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(el) },
    // 整块也是它自己的验证边界。其他分区的加载状态不阻塞已就绪的导航或分类栏。
    region,
    target: {
      cardinality: 'one',
      css: [css],
      must: [
        { kind: 'self', css },
        { kind: 'role', equals: roleOf(el) },
        { kind: 'visible', equals: true },
        { kind: 'descendant', css: entry },
        { kind: 'not', condition: protectedControls },
      ],
      signals: [
        { kind: 'self', css, weight: 3 },
        { kind: 'descendant', css: entry, weight: 2 },
      ],
      exclude: [],
    },
    verify: {
      ready: 'regionVisible',
      coverage: 'target',
      empty: 'reject',
    },
  }
  const candidates: Candidate[] = []
  const whole: Candidate = {
    name: '整个' + name,
    fingerprint: area,
    count: 1,
    explanation: heading
      ? '核对模块标题、局部结构和内部入口，不依赖榜单顺序或条目内容。'
      : '使用容器及内部入口的结构定位整个区域，不依赖入口文案和排列顺序。',
  }
  if (resolved && controls.length && agrees(whole, adapter, new Set([el]))) {
    candidates.push(whole)
    if (links.length >= 2) {
      const group: FingerprintV1 = {
        ...area,
        intent: '定位' + name + '内的可见链接',
        target: {
          cardinality: 'many',
          css: [css + ' ' + link],
          must: [
            { kind: 'role', equals: 'link' },
            { kind: 'visible', equals: true },
            { kind: 'self', css: link },
          ],
          signals: [
            { kind: 'role', equals: 'link', weight: 3 },
            { kind: 'self', css: link, weight: 2 },
          ],
          exclude: [],
        },
      }
      const visibleLinks: Candidate = {
        name: '区域内的可见链接',
        fingerprint: group,
        count: links.length,
        explanation: '包含区域内新增的可见链接，排除按钮及区域外的入口。',
      }
      // 入口数必须与 SDK 实际选中的整个节点集合完全一致。
      if (agrees(visibleLinks, adapter, new Set(links))) candidates.push(visibleLinks)
    }
  }
  return {
    intent: area.intent,
    fingerprint: area,
    candidates,
    clarification: {
      kind: 'region' as const,
      linkCount: links.length,
      ...(heading && { heading: heading.equals }),
      ...(!candidates.length && {
        reason:
          'decision' in matched && matched.reasonCode === 'AMBIGUOUS_REGION'
            ? ('duplicate' as const)
            : ('unverified' as const),
      }),
    },
    summary: candidates.length
      ? '选中了' + name + '，其中有' + links.length + '个可见链接。'
      : '选中了' + name + '，当前结构不足以唯一定位，请补充范围或点选具体入口。',
  }
}

function areaName(el: Element, heading: boolean, links: number) {
  if (isCarousel(el)) return '轮播图'
  if (heading) return '内容模块'
  if (el.matches('[role=tablist]') || el.querySelector(':scope > [role=tab] ~ [role=tab]'))
    return '分类标签栏'
  if (el.matches('[role=toolbar]')) return '工具栏'
  if (el.matches('[role=search]')) return '搜索区域'
  return links >= 2 || el.matches(navigation) ? '导航区域' : '控件区域'
}
