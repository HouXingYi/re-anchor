/**
 * @file 语义区域、轮播图与带标题内容模块的边界识别与整区/区内链接指纹生成器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`、`discovery/discovery.ts`、`discovery/resolve-groups.ts`、
 *   `discovery/card-groups.ts`、`locator/structure.ts`、`picker/popup.ts` 与 `content/evidence.ts` 调用。
 * - 下游：依赖 `discovery/headings.ts` 提取局部标题锚点、`discovery/landmarks.ts` 与 `discovery/controls.ts`
 *   界定容器与敏感输入保护，通过 `@re-anchor/matcher` 的 `resolveRegion` 和 `locator/strategies.ts` 的 `agrees`
 *   在生成时即时核验整区及区内可见链接的精确命中集合。
 */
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
import { attr, simpleClass, stableId, shadowPath } from '../locator/anchors'
import { interactive, isSensitive, isPageSurface, safeText } from './controls'
import { agrees, type Candidate } from '../locator/strategies'
import { moduleHeading, belongsToHeading } from './headings'
import { landmarkSelector, navigationSelector as navigation } from './landmarks'

/** 允许识别为内容区域容器的标签与地标集合。 */
const containers = landmarkSelector + ',div,ul,ol'

/** 区域内链接入口选择器。 */
const link = ':is(a[href],[role=link])'

/** 早期版本的区域入口特征选择器（保留用于 `isAreaRule` 向后兼容历史指纹识别）。 */
const legacyEntry = link + ',button,[role=button],[role=menuitem],[role=tab]'

/** 标准区域内可交互入口选择器（排除隐藏或文件输入框，避免隐藏上传器触发误判）。 */
const standardEntry =
  ':is(' +
  interactive +
  ',[role=checkbox],[role=switch],[onclick],[data-action],[data-command],[tabindex="0"]):not(input[type=file],input[type=hidden],[hidden])'

/** 完整区域入口选择器（在标准入口外兼容带 `title` 且含 SVG 图标的自定义按钮）。 */
const entry = standardEntry + ',div[title]:has(svg),span[title]:has(svg)'

/**
 * 采集和实时匹配共享的敏感输入保护条件（`not` 约束）：
 * - 任何密码框、一次性验证码或信用卡输入框无论是否隐藏均触发保护；
 * - 文件输入框（`input[type=file]`）仅在占用布局（`layoutDescendant`）时触发保护，允许忽略常见页面头部隐藏的不可见上传器。
 */
export const protectedControls: Feature = {
  kind: 'any',
  conditions: [
    {
      kind: 'descendant',
      css: 'input[type=password],[autocomplete*=password i]:not([role=combobox][autocomplete="new-password" i]:not([type=password])),[autocomplete=one-time-code i],[autocomplete^="cc-" i]',
    },
    { kind: 'layoutDescendant', css: 'input[type=file]' },
  ],
}

/** 禁止作为区域 ID/类名/标签锚点的敏感词元正则。 */
const privateId =
  /secret|private|token|signature|password|credential|cookie|auth|access[-_]?key|session/i

/** 识别轮播根容器的词边界正则（排除单张 slide、轨道 track 与普通滑杆 `[role=slider]`）。 */
const carouselRoot = /(?:^|[\s_-])(?:carousel|swiper|slideshow|slider|rotator)(?:$|\s)/i

/** 识别 WAI-ARIA `aria-roledescription` 轮播声明的正则。 */
const carouselRole = /^(?:carousel|slideshow|轮播图?|幻灯片)$/i

/**
 * 判断元素是否为轮播图整区容器：
 * 满足显式 `aria-roledescription` 轮播声明，或命中轮播根类名且包含多幅媒体（或单幅媒体加切换按钮）。
 * 轮播整区独立于当前展示图片的标题和切换状态，切图后仍稳定命中。
 *
 * @param el 候选容器元素
 * @returns 是否为轮播图根容器
 */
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

/**
 * 为候选区域容器按稳定性优先级构造局部选择器列表（地标 role -> 稳定 ID -> 轮播 roleDescription ->
 * 静态 `aria-label` -> 自定义标签 -> 稳定类名 -> 语义标签名）。轮播图故意跳过会随切图变化的 `aria-label`。
 *
 * @param el 候选区域元素
 * @returns 候选局部 CSS 选择器列表
 */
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

/**
 * 为区域生成基于结构与语义锚点的 CSS 选择器：
 * 1. 先尝试本节点唯一局部选择器；
 * 2. 对无 `role` 无稳定 ID 的标签栏，尝试用 `:has(> [role=tab] ~ [role=tab])` 结构特征定位；
 * 3. 若页面有多个同类区域，最多向上借用 3 层祖先局部选择器进行限定消歧；
 * 4. 仍不唯一时返回首选基础选择器并标记 `unique: false`（交由 `region.heading` 标题进一步消歧）。
 *
 * @param el 候选区域元素
 * @returns 选择器字符串与是否全局唯一的标记
 */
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

/**
 * 判断一条指纹是否属于“整块区域规则”（用于预览报告中避免把区域内动态文本误当成标签）。
 *
 * @param fp 待检查指纹
 * @returns 是否为整区定位指纹
 */
export function isAreaRule(fp: FingerprintV1) {
  return (
    fp.target.cardinality === 'one' &&
    fp.target.must.some(
      (f) => f.kind === 'descendant' && [entry, standardEntry, legacyEntry].includes(f.css),
    )
  )
}

/**
 * 判断元素是否具备成为区域容器的基本条件（非交互控件、属于容器标签或自定义组件、且内部存在有效入口）。
 *
 * @param el 候选元素
 * @returns 是否为合格的区域容器
 */
export function isAreaContainer(el: Element) {
  return (
    !el.matches(interactive) &&
    (el.matches(containers) || el.localName.includes('-')) &&
    !!el.querySelector(entry)
  )
}

/**
 * 手点留白落在透明内层包装上时，若外层存在几何位置与尺寸完全重合（误差 `<= 1px`）且
 * 不包含任何额外可见入口的导航地标（如 `<site-bar role="banner"><div class="layout">...`），
 * 优先提升到该语义地标，同时避免把工具栏内的小组按钮误扩成整个栏。
 *
 * @param clicked 用户点击的容器元素
 * @returns 等价的外层语义地标；不满足等价条件时返回 `undefined`
 */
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

/**
 * 给定被点击（或被检测）的非交互元素，查找其归属的语义区域或带局部标题的内容模块：
 * - 若元素本身就是导航栏或轮播图，直接返回自身；
 * - 否则在允许深度内（`exact=true` 为 0 层，否则最多向上 5 层）寻找带唯一模块标题且
 *   标题分支之外仍含其他内容入口的本级模块（解决标题栏本身只带一个“更多”链接的问题）。
 *
 * @param clicked 起始元素
 * @param exact 是否仅检查当前节点自身而不向上归并
 * @returns 命中的区域容器及可选的局部标题锚点
 */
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

/**
 * 为发现阶段和区域回查提供统一的区域名称来源：
 * - 轮播图统一命名为“轮播图”（屏蔽随切图变化的当前图标题）；
 * - 非地标容器或无 `aria-label` 的通用区块，复用 `areaAt(el, true)` 提取的稳定模块标题。
 *
 * @param el 区域元素
 * @returns 区域展示标题（无特定标题时返回 `undefined`）
 */
export function regionLabel(el: Element) {
  if (isCarousel(el)) return '轮播图'
  if (
    !el.matches(landmarkSelector) ||
    (el.matches('article,section,[role=region],[role=group]') && !el.hasAttribute('aria-label'))
  )
    return areaAt(el, true)?.heading?.equals
}

/**
 * 为被选中的区域容器生成并核验“整个区域”与“区域内的可见链接”（当可见链接 `>= 2` 时）两套候选指纹：
 * - 拒绝整页表面（抛 `OBSCURED_TARGET`）与含敏感输入/受保护控件的区域（抛 `SENSITIVE_CONTROL`）；
 * - 使用 `resolveRegion` 与 `agrees` 双重核验唯一性；无法消歧时清空 `candidates` 并在 `clarification` 中标注原因
 *   （`duplicate` 或 `unverified`），仅保留主指纹作为澄清线索，绝不生成可发布误配规则。
 *
 * @param clicked 选中的容器或触发区域归并的节点
 * @param adapter 本地 DOM 匹配适配器
 * @param exact 是否仅精确检查 `clicked` 本身
 * @param direct 是否由用户直接点选/切层到该容器（允许仅含 1 个入口的真实容器被直接选中）
 * @returns 区域采集结果与澄清对象；若不构成合格区域则返回 `undefined`
 */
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

/** 根据轮播、标题、角色、同构兄弟卡片与链接数量为区域生成简洁的中文类别名。 */
function areaName(el: Element, heading: boolean, links: number) {
  if (isCarousel(el)) return '轮播图'
  if (heading) return '内容模块'
  if (el.matches('[role=tablist]') || el.querySelector(':scope > [role=tab] ~ [role=tab]'))
    return '分类标签栏'
  if (el.matches('[role=toolbar]')) return '工具栏'
  if (el.matches('[role=search]')) return '搜索区域'
  if (el.matches(navigation)) return '导航区域'
  const cls = simpleClass(el)
  if (
    el.matches('article,li,[role=listitem]') ||
    (cls &&
      el.parentElement &&
      el.parentElement.querySelectorAll(
        ':scope > ' + CSS.escape(el.localName) + '.' + CSS.escape(cls),
      ).length >= 2)
  )
    return '列表卡片'
  return links >= 2 ? '导航区域' : '控件区域'
}
