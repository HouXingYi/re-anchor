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
import { simpleClass, stableId } from '../locator/anchors'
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

/**
 * 沿父链寻找距离链接最近的、在当前 DOM 根下全局唯一且可见的语义地标/容器选择器。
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

/**
 * 提取链接的结构形态家族选择器（区分封面媒体链接、标题内链接与普通纯文字链接），
 * 用于把同一卡片内指向相同 URL 的“封面”与“标题”明确拆开，不依赖 DOM 顺序或动态文本。
 *
 * @param element 链接元素
 * @returns 家族选择器 `family`、是否含视觉媒体 `visual` 及是否具备结构特征 `structured`
 */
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

/**
 * 在 `linkShape` 基础上进一步识别链接所在的可重复卡片包装选择器（`article`/`li` 或重复出现的类名容器）。
 *
 * @param element 链接元素
 * @param area 当前已确定的外层区域选择器（向上查找时到此为止）
 * @returns 含卡片选择器 `card` 的完整链接家族描述
 */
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
