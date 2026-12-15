import {
  roleOf,
  resolveRegion,
  visible,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
} from '@re-anchor/matcher'
import { simpleClass, stableId, shadowPath } from './anchors'
import { interactive, isSensitive, isPageSurface } from './controls'
import { agrees, type Candidate } from './strategies'
import { moduleHeading, belongsToHeading } from './headings'

const navigation = 'nav,[role=navigation],[role=menu],[role=menubar],[role=tablist],[role=toolbar]'
const containers = navigation + ',div,section,header,footer,aside,ul,ol,article,[role=region]'
const link = ':is(a[href],[role=link])'
const entry = link + ',button,[role=button],[role=menuitem],[role=tab]'
const privateInputs =
  'input[type=password],input[type=file],[autocomplete*=password],[autocomplete=one-time-code],[autocomplete^="cc-"]'
const privateId =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

function localSelectors(el: Element) {
  const tag = CSS.escape(el.localName)
  const options: string[] = []
  const cls = simpleClass(el)
  if (cls && !privateId.test(cls)) options.push(tag + '.' + CSS.escape(cls))
  if (stableId(el.id) && !privateId.test(el.id)) options.push('#' + CSS.escape(el.id))
  const role = el.getAttribute('role')
  if (role && /^(navigation|menu|menubar|tablist|toolbar|region)$/.test(role))
    options.push(tag + '[role="' + role + '"]')
  if (el.matches('nav,section,header,footer,aside,ul,ol,article')) options.push(tag)
  return options
}

/** 只使用结构与语义锚点。多个区域拥有相同 class 时，尝试用近邻父级区分。 */
function regionSelector(el: Element) {
  const root = el.getRootNode() as DomRoot
  const options = localSelectors(el)
  const unique = (css: string) => root.querySelectorAll(css).length === 1 && el.matches(css)
  for (const css of options) if (unique(css)) return { css, unique: true }
  const css = options[0] || CSS.escape(el.localName)
  for (
    let parent = el.parentElement, depth = 0;
    parent && depth < 3 && !parent.matches('html,body');
    parent = parent.parentElement, depth++
  ) {
    for (const ancestor of localSelectors(parent)) {
      const scoped = ancestor + ' ' + css
      if (unique(scoped)) return { css: scoped, unique: true }
    }
  }
  return { css, unique: false }
}

export function isAreaRule(fp: FingerprintV1) {
  return (
    fp.target.cardinality === 'one' &&
    fp.target.must.some((f) => f.kind === 'descendant' && f.css === entry)
  )
}

export function isAreaContainer(el: Element) {
  return !el.matches(interactive) && el.matches(containers) && !!el.querySelector(entry)
}

/** 标题栏本身常只带一个“更多”链接。优先选择同时含标题与内容的本级模块。 */
export function areaAt(clicked: Element) {
  if (clicked.matches(interactive)) return
  const isContainer = isAreaContainer(clicked)
  for (
    let el: Element | null = clicked, depth = 0;
    el && depth <= 5 && !el.matches('html,body,main');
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

/** 用户点选时提供整区和区内链接两种范围。 */
export function pickArea(clicked: Element, adapter: LocalRootAdapter) {
  const selected = areaAt(clicked)
  if (!selected) return
  const { el, heading } = selected
  if (isPageSurface(el)) throw Error('OBSCURED_TARGET')
  if (isSensitive(el) || el.querySelector(privateInputs)) throw Error('SENSITIVE_CONTROL')
  const controls = [...el.querySelectorAll(entry)].filter(visible)
  if (controls.some(isSensitive)) throw Error('SENSITIVE_CONTROL')
  if (controls.length < 2 && !el.matches(navigation)) return
  const links = controls.filter((node) => node.matches(link) && roleOf(node) === 'link')
  const { css, unique } = regionSelector(el)
  const region = { css, cardinality: 'one' as const, ...(heading && { heading }) }
  const matched = resolveRegion(el.getRootNode() as DomRoot, region)
  const resolved = 'area' in matched && matched.area === el && (unique || !!heading)
  const name = heading
    ? '内容模块'
    : links.length >= 2 || el.matches(navigation)
      ? '导航区域'
      : '控件区域'
  const area: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: '定位整个' + name,
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(el) },
    ...(heading && { region }),
    target: {
      cardinality: 'one',
      css: [css],
      must: [
        { kind: 'self', css },
        { kind: 'role', equals: roleOf(el) },
        { kind: 'visible', equals: true },
        { kind: 'descendant', css: entry },
        { kind: 'not', condition: { kind: 'descendant', css: privateInputs } },
      ],
      signals: [
        { kind: 'self', css, weight: 3 },
        { kind: 'descendant', css: entry, weight: 2 },
      ],
      exclude: [],
    },
    verify: {
      ready: heading ? 'regionVisible' : 'documentReady',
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
        region,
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
        verify: { ...area.verify, ready: 'regionVisible' },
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
