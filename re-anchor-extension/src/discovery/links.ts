/**
 * @file 链接形态识别、公开安全路径提取、同址比较与链接多策略候选生成器。
 *
 * 上下游位置：
 * - 上游：由 `locator/locator.ts`（链接单选与同区整组候选）、`discovery/resolve-groups.ts`（链接分组拆分与卡片扩展）、
 *   `content/evidence.ts`、`content/preview.ts` 与 `picker/popup.ts` 调用。
 * - 下游：依赖 `locator/anchors.ts`、`discovery/controls.ts`、`discovery/landmarks.ts`；
 *   严格过滤含令牌/凭据/长数字的私密链接，区分封面链接与文字标题链接，并拒绝跨未区分分区错误合并整组。
 */
import {
  accessibleName,
  type DomRoot,
  type FingerprintV1,
  type Feature,
  visible,
} from '@re-anchor/matcher'
import {
  actionKeys,
  attr,
  dataKey,
  moduleHashClass,
  safeAttr,
  stableClasses,
  stableId,
} from '../locator/anchors'
import { safeText } from './controls'
import { navigationSelector } from './landmarks'
import type { Candidate } from '../locator/strategies'

/** 用于查找链接最近唯一所属区域的地标与列表容器选择器。 */
const landmark =
  navigationSelector + ',header,footer,main,section,aside,ul,ol,[role=feed],[role=list]'

/** 用于识别“封面/媒体链接”的内嵌视觉媒体标签选择器。 */
const media = 'img,picture,video,canvas'

/**
 * 过滤掉纯播放计数、弹幕数、点赞数、视频时长（如 `13.3万 59 01:34`）以及含脱敏占位符的动态文案，
 * 仅保留适合作为封面阅读提示的静态标题。
 *
 * @param value 候选标题文本
 * @returns 清洗后的静态标题；若仅是动态统计数字则返回 `undefined`
 */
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

/**
 * 为包含图片/视频/画布的封面链接提取稳定的可读标签；
 * 依次尝试 `aria-label`、`title`、首张图片 `alt`，跳过动态播放数据，无静态标题时统一回退为“封面链接”。
 *
 * @param el 链接元素
 * @returns 封面链接展示名；非媒体链接返回 `undefined`
 */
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

/**
 * 在同一卡片容器内查找与当前封面共享公开链接路径的唯一文字标题链接，
 * 仅用于为指纹 `intent` 生成友好阅读提示，绝不写入定位条件，也不跨卡片全局搜索。
 *
 * @param element 当前封面链接元素
 * @param card 所属卡片容器选择器
 * @param path 当前链接的公开路径 CSS 匹配片段
 * @returns 卡片内唯一的静态标题文案（若存在）
 */
function titleInCard(element: Element, card: string, path: string) {
  const titles = element.closest(card)?.querySelectorAll('a' + path + ':not(:has(' + media + '))')
  if (!titles || titles.length !== 1 || !visible(titles[0])) return
  return coverTitle(accessibleName(titles[0]))
}

/** 禁止进入公开路径或链接类名的敏感语义路径词元正则（防止泄露令牌、用户主页 ID、签名回调等）。 */
const privatePath =
  /(?:secret|token|password|passwd|auth|oauth|session|signature|accesskey|credential|private|nonce|account|ticket|reset|verify|callback|signed|api[-_]?key|(?:^|\/)(?:key|sign|sig|user|profile)(?:\/|$))/i

/**
 * 从 `a[href]` 提取可安全写入 CSS 选择器的公开路径匹配器（剥离 `?query` 与 `#hash`）。
 * - 长度不超过 180，仅允许安全 URL 字符集；
 * - 拒绝含敏感词元、邮箱、`@`、32 位以上随机串、6 位以上连续数字、账号密码字段或非 `http(s)` 协议；
 * - 生成 `:is([href="p"],[href^="p?"],[href^="p#"])` 严格保留路径边界，避免 `/video/A` 误命中 `/video/AB`。
 *
 * @param element 链接元素
 * @returns 可直接拼接进 CSS 选择器的公开路径片段；不安全或无效时返回 `undefined`
 */
export function publicDestination(element: Element) {
  const href = element.getAttribute('href')?.trim()
  if (!href) return
  const [path] = href.split(/[?#]/, 1)
  if (!path || path.length > 180 || privatePath.test(path)) return
  if (!/^(?:(?:https?:)?\/\/[a-z0-9.-]+(?::\d{1,5})?)?[a-z0-9_~./-]*$/i.test(path)) return
  if (path.includes('@') || /[a-z0-9_-]{32,}|\d{6,}/i.test(path)) return
  // 若原链接带查询串但路径部分退化为根路径 '/' 或 '.'，去掉参数后会失去指向意义，直接拒绝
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

/** 比较两个链接是否指向同一内容时可忽略的纯埋点/追踪查询参数名。 */
const trackingParameter = /^(?:utm_[a-z_]+|spm(?:_id(?:_from)?)?|vd_source|gclid|fbclid)$/i

/**
 * 计算公开链接剥离埋点参数并按参数名排序后的规范完整 URL，用于判断封面与标题是否指向同一内容。
 *
 * @param link 链接元素
 * @returns 归一化后的完整 URL；非公开链接返回 `undefined`
 */
function publicLinkKey(link: Element) {
  if (!publicDestination(link)) return
  const url = new URL(link.getAttribute('href')!.trim(), link.ownerDocument.baseURI)
  for (const name of [...url.searchParams.keys()]) {
    if (trackingParameter.test(name)) url.searchParams.delete(name)
  }
  url.searchParams.sort()
  return url.href
}

/**
 * 判断两个公开链接在忽略埋点参数（如 `spm_id`、`utm_*`）后是否指向完全相同的目标地址
 * （若带有业务区分参数如 `?v=another-video`，则视为不同内容）。
 *
 * @param left 第一个链接元素
 * @param right 第二个链接元素
 * @returns 是否指向同一公开目标
 */
export function samePublicDestination(left: Element, right: Element) {
  const destination = publicLinkKey(left)
  return destination !== undefined && destination === publicLinkKey(right)
}

/** 统计节点在父元素下同标签直接兄弟的数量。 */
function sameTagSiblingCount(el: Element) {
  if (!el.parentElement) return 0
  return Array.from(el.parentElement.children).filter(
    (sibling) => sibling.localName === el.localName,
  ).length
}

/** 判断节点是否属于存在同类兄弟的列表行/项容器（`li`/`tr`/`article`/`[role=listitem]`/`[role=row]`）。 */
function isRepeatingRow(el: Element) {
  return el.matches('li,tr,article,[role=listitem],[role=row]') && sameTagSiblingCount(el) > 1
}

/**
 * 判断候选容器是否位于重复列表行内部（例如 `<li><div data-testid="title-wrap-1">...</div></li>`）：
 * 若节点自身或到达外层地标前的祖先是带兄弟的列表行，则该节点属于行内局部包装，不能充当整组列表的 `region`。
 */
function insideRepeatingRow(el: Element) {
  for (let cur: Element | null = el; cur && !cur.matches('html,body'); cur = cur.parentElement) {
    if (isRepeatingRow(cur)) return true
    if (cur.matches(landmark)) return false
  }
  return false
}

/**
 * 沿父链寻找距离链接最近的、在当前 DOM 根下全局唯一且可见的语义地标/容器选择器。
 * 依次尝试稳定 ID、操作/测试属性（`data-testid` 等）、安全业务 `data-*` 属性、地标 `aria-label`、
 * 稳定类名与标准地标标签；若父节点是重复列表行或嵌套在重复列表行内部的唯一包装层，
 * 则继续向上寻找包含全部兄弟行的共同列表区域，避免把整个列表缩窄为单行；
 * 同时保留左右并列带独立稳定 `#id` 的非列表面板（如 `#left-panel` / `#right-panel`）。
 *
 * @param element 链接元素
 * @returns 唯一区域选择器；找不到则返回 `undefined`
 */
function nearestRegion(element: Element) {
  const root = element.getRootNode() as DomRoot
  for (
    let parent = element.parentElement;
    parent && !parent.matches('html,body');
    parent = parent.parentElement
  ) {
    if (insideRepeatingRow(parent)) continue
    const siblingCount = sameTagSiblingCount(parent)
    if (siblingCount > 1 && !parent.matches(landmark) && !stableId(parent.id)) continue
    const tag = CSS.escape(parent.localName)
    const selectors: string[] = []
    if (stableId(parent.id) && !privatePath.test(parent.id))
      selectors.push('#' + CSS.escape(parent.id))
    for (const { name, value } of Array.from(parent.attributes)) {
      if (
        (actionKeys.includes(name) || dataKey(name)) &&
        safeAttr(value) &&
        !privatePath.test(value)
      ) {
        selectors.push(tag + attr(name, value))
      }
    }
    const aria = parent.getAttribute('aria-label')?.trim()
    if (
      aria &&
      parent.matches(landmark) &&
      aria.length <= 60 &&
      safeText(aria) === aria &&
      !privatePath.test(aria)
    ) {
      selectors.push(tag + attr('aria-label', aria))
    }
    const cls = stableClasses(parent).find((c) => !privatePath.test(c))
    if (cls) selectors.push(tag + '.' + CSS.escape(cls))
    if (parent.matches(landmark)) selectors.push(tag)
    for (const css of selectors) {
      if (root.querySelectorAll(css).length === 1 && visible(parent)) return css
    }
  }
}

/**
 * 提取链接的结构形态家族选择器（区分封面媒体链接、标题外包/内嵌链接、可复用操作属性链接与普通纯文字链接），
 * 用于把同一卡片内指向相同 URL 的“封面”与“标题”明确拆开，也能区分现代列表中“商品/Issue 标题”与价格/作者/标签链接。
 *
 * @param element 链接元素
 * @param scopeRoot 用于统计 `actionKey` 是否在所属列表/区域内共享复用的作用域容器（避免跨独立列表误判）
 * @param regionEl 可选的已确定外层区域节点（若 `regionEl` 本身即是标题节点，不再重复叠加 `h1 ` 祖先约束）
 * @returns 家族选择器 `family`、不含外层标题前缀的内层片段 `innerFamily`、外层标题节点 `heading`、
 *          是否含视觉媒体 `visual`、是否仅靠哈希类区分 `hashOnly` 及是否具备结构特征 `structured`
 */
export function linkShape(element: Element, scopeRoot?: ParentNode, regionEl?: Element | null) {
  const scope =
    scopeRoot ??
    element.closest('ul,ol,tbody,[role=list],[role=feed],section,nav,aside,header,footer') ??
    (element.getRootNode() as DomRoot)
  const tag = CSS.escape(element.localName)
  const base = element.matches('a[href]') ? 'a[href]' : tag + '[role="link"]'
  // 仅当操作属性在当前列表/区域内存在多个同值副本时才视为同类“形态家族”；逐项唯一属性（含跨不同列表重复的 item-1）不拆散同类分组
  const actionKey = actionKeys.find((k) => {
    const val = element.getAttribute(k) || ''
    return (
      safeAttr(val) &&
      !privatePath.test(val) &&
      scope.querySelectorAll(base + attr(k, val)).length > 1
    )
  })
  // 保留前 3 个稳定语义类并规范排序（消除同类元素 class 书写顺序差异，自动跳过易变状态类与 CSS Modules 哈希类），
  // 同时与共享 actionKey 叠加（不再互斥二选一），防止通用类 `.link` 或通用 `data-testid="row-link"` 掩盖 `.product-title`
  const safeClasses = stableClasses(element)
    .filter((c) => !privatePath.test(c))
    .sort()
    .slice(0, 3)
  const hasHashClass = Array.from(element.classList).some((c) => moduleHashClass.test(c))
  const visual = !!element.querySelector(media)
  const rawHeading = element.parentElement?.closest('h1,h2,h3,h4,h5,h6,[role=heading]')
  // 若 region 本身就是该标题元素（如 `#firstHeading`）或其后代，不能再在局部选择器里叠加 `h1 `，否则拼出 `#firstHeading h1 a` 永不命中
  const heading =
    rawHeading && (!regionEl || (regionEl !== rawHeading && regionEl.contains(rawHeading)))
      ? rawHeading
      : null
  // 兼容 HTML5 标准写法：链接包裹标题（如 `<a class="..."><h2 ...>商品标题</h2></a>`）
  const innerHeading = !visual && !rawHeading ? element.querySelector('h1,h2,h3,h4,h5,h6') : null
  let innerFamily = base
  if (actionKey) innerFamily += attr(actionKey, element.getAttribute(actionKey)!)
  for (const cls of safeClasses) innerFamily += '.' + CSS.escape(cls)
  let family = innerFamily
  if (visual) {
    innerFamily += ':has(' + media + ')'
    family = innerFamily
  } else if (heading) {
    family = CSS.escape(heading.localName) + ' ' + innerFamily
  } else if (innerHeading) {
    innerFamily += ':has(' + CSS.escape(innerHeading.localName) + ')'
    family = innerFamily
  } else {
    innerFamily += ':not(:has(' + media + '))'
    family = innerFamily
  }
  const hasSemanticTrait = Boolean(
    actionKey || heading || innerHeading || visual || safeClasses.length,
  )
  return {
    family,
    innerFamily,
    heading,
    visual,
    hashOnly: hasHashClass && !hasSemanticTrait,
    structured: hasSemanticTrait,
  }
}

/**
 * 在 `linkShape` 基础上进一步识别链接所在的可重复卡片包装选择器（`article`/`li`、重复 `data-*` 容器或重复出现的类名容器）。
 * 当平铺重复标题本身充当卡片包装（如 `<div id="results"><h3 class="title"><a>...</a></h3>...</div>`）时，
 * 自动消除 `card` 与 `heading` 的重复叠加（避免拼出 `h3.title h3 a`）。
 *
 * @param element 链接元素
 * @param area 当前已确定的外层区域选择器（向上查找时到此为止）
 * @param regionEl 可选的已确定外层区域节点
 * @returns 含卡片选择器 `card` 及去重后组内形态 `groupFamily` 的完整链接家族描述
 */
function linkFamily(element: Element, area?: string, regionEl?: Element | null) {
  const shape = linkShape(element, regionEl ?? undefined, regionEl)
  // 同一个卡片中的封面与标题经常跳转到同一地址。用控件结构与局部容器区分，
  // 不依赖列表顺序、播放计数和鼠标悬停时出现的文案。
  let card: string | undefined
  let cardEl: Element | undefined
  for (
    let parent = element.parentElement;
    parent && !parent.matches('html,body');
    parent = parent.parentElement
  ) {
    if (area && parent.matches(area)) break
    if (!parent.parentElement) continue
    const candidates: string[] = []
    // 优先识别带重复语义 `data-*` / 操作属性的现代列表项容器（如 `div[data-component-type="s-search-result"]`）
    for (const { name, value } of Array.from(parent.attributes)) {
      if (
        (dataKey(name) || actionKeys.includes(name)) &&
        safeAttr(value) &&
        !privatePath.test(value)
      ) {
        candidates.push(CSS.escape(parent.localName) + attr(name, value))
      }
    }
    const safeCls = stableClasses(parent).find((c) => !privatePath.test(c))
    if (parent.matches('article,li,[role=listitem]') || safeCls) {
      candidates.push(CSS.escape(parent.localName) + (safeCls ? '.' + CSS.escape(safeCls) : ''))
    }
    const matched = candidates.find(
      (selector) => parent.parentElement!.querySelectorAll(':scope > ' + selector).length > 1,
    )
    if (matched) {
      card = matched
      cardEl = parent
      break
    }
  }
  // 若重复卡片自身即是外层标题（如平铺 `h3.title > a`），去掉 family 前置的重复 `h3 `
  const groupFamily = cardEl && shape.heading === cardEl ? shape.innerFamily : shape.family
  // 若链接仅携带被过滤的 CSS Modules 哈希类且无任何稳定语义特征，禁止仅凭外层 li/card 泛化为无差别 `li > a` 规则（防动态新增异用途链接误屏蔽）
  const structured = shape.hashOnly ? false : Boolean(card || shape.structured)
  return { ...shape, card, groupFamily, structured }
}

/** 为链接候选指纹写入目标 CSS、`must` 约束（含可见性与可选名称）及权重信号。 */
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

/**
 * 为链接元素生成“指定单项链接”与“同区同类链接整组”两类候选指纹：
 * - 单项候选：利用区域、结构形态与公开路径定位；若 URL 依靠查询参数（如 `?v=`、`?bvid=`）区分对象，
 *   则不直接凭公共路径锁定单项，防止把整个列表误判为唯一单项；
 * - 整组候选：若同类包装是区域的直接子项，收窄为两级子代选择器避免卷入展开菜单里的嵌套同名项；
 *   若同类链接散落在多个未区分的独立相邻分区中，拒绝给出跨分区整组候选。
 *
 * @param element 目标链接元素
 * @param base `locator/locator.ts` 构造的基础指纹模板
 * @param label 脱敏后的展示标签
 * @returns 可供后续 `enrich()` 或 `resolveGroups()` 核验的候选数组
 */
export function linkCandidates(element: Element, base: FingerprintV1, label: string): Candidate[] {
  const one = structuredClone(base)
  const area = base.region?.css ?? (!base.units ? nearestRegion(element) : undefined)
  if (area) {
    one.region = { css: area, cardinality: 'one' }
    one.verify.ready = 'regionVisible'
  }
  const root = element.getRootNode() as DomRoot
  const regionEl = area ? root.querySelector(area) : null
  const region = regionEl ?? root
  const { family, groupFamily, card, visual, structured } = linkFamily(element, area, regionEl)
  const path = publicDestination(element)
  const safeLabel =
    label && !label.includes('[脱敏]') && label !== '封面链接' && label === accessibleName(element)
      ? label
      : undefined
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
  let groupSelector = structured ? [card, groupFamily].filter(Boolean).join(' ') : selector
  // 当每个导航项都有相同的直接包装层，限定两段父子关系，不把展开菜单的同名项混进来。
  if (
    structured &&
    area &&
    card &&
    element.parentElement?.matches(card) &&
    element.parentElement.parentElement === region
  ) {
    groupSelector = ':is(' + area + ' > ' + card + ') > ' + groupFamily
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
