/**
 * @file 静态脱敏 DOM 快照冻结与匹配结果可读报告生成器。
 *
 * 上下游位置：
 * - 上游：由 `content/content.ts`（`capture.snapshot`）、`picker/popup-evidence.ts`（悬浮面板展开取证）、
 *   `content/preview.ts` 与 `content/guards.ts` 调用。
 * - 下游：仅在显式请求时将当前文档或最内层 Open Shadow 根克隆为纯静态离线 HTML 副本（绝不污染业务网页 DOM），
 *   剔除脚本、表单值、敏感控件与私密属性，保留 `data-ra-id` 离线核对键与必要布局样式，供桌面端回放实验室验证。
 */
import {
  accessibleName,
  compile,
  layoutBounds,
  locatePopup,
  popupBounds,
  sdkVersion,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
  type MatchResult,
  type RuleBundle,
} from '@re-anchor/matcher'
import type { Snapshot } from '../../../contracts/policy'
import { localRoot } from '../locator/anchors'
import { iconPath, isSensitive, safeText } from '../discovery/controls'
import { mediaLabel, publicDestination } from '../discovery/links'
import { isAreaRule } from '../discovery/regions'

/** 禁止复制进静态快照的危险或无关标签（脚本、样式、嵌入框架、表单多行文本、原始 SVG 等）。 */
const unsafeTag =
  /^(script|link|base|style|iframe|frame|object|embed|template|meta|noscript|source|svg|math|textarea|portal|applet|xmp|plaintext|noembed|noframes|title)$/i

/** 允许复制到静态副本的安全属性白名单（绝不复制 `on*` 事件处理器、`src`、`value` 等属性）。 */
const attribute =
  /^(id|class|role|name|type|title|alt|for|disabled|hidden|dir|open|checked|selected|placeholder|popovertarget|aria-[a-z-]+|data-[a-z][\w-]*)$/i

/** 即使命中白名单也强制过滤的敏感或框架临时属性名（如令牌、凭据、Vue/React 私有属性及本扩展保留前缀）。 */
const forbidden =
  /secret|token|nonce|credentials?|auth|password|signature|cookie|access[-_]?key|^data-ra-|^data-v-|^data-react/i

const encoder = new TextEncoder()

/**
 * 将指定 DOM 根递归冻结为离线安全 HTML 文档：
 * - 在独立 `HTMLDocument` 中构造静态副本，通过 `data-ra-id` 标注离线身份键，原业务网页零改动；
 * - 受 3 MB 字节、24,000 节点、96 层深度的硬预算约束，触及上限或遗漏目标节点时设置 `truncated = true`；
 * - 对 `<svg>` 仅白名单重绘最多 6 条纯几何 `<path d>` 以便无文字图标可离线重验，剥离一切事件与外部引用；
 * - 对 `layoutGroup` 冻结直接父子几何位置、对 `popupPanel` 冻结可视框尺寸，使离线实验室在任意视口宽度下均可复现匹配。
 *
 * @param root 待冻结的文档或最内层 Open Shadow 根
 * @param expectedNodes 本次匹配命中的真实目标节点列表
 * @param layoutParent 若为卡片组规则，传入卡片组的直接公共父容器以冻结网格坐标
 * @param popupPanel 若为悬浮面板规则，传入面板外壳以冻结可视尺寸
 * @returns 静态 HTML 字符串、命中的 `data-ra-id` 列表、总节点数、截断标记及是否局部根标记
 */
// 仅在显式采集时执行，不向业务页面注入标识，不复制可执行属性、URL 参数、脚本及表单值。
function freeze(
  root: DomRoot,
  expectedNodes: Element[],
  layoutParent?: Element | null,
  popupPanel?: Element,
) {
  const doc = document.implementation.createHTMLDocument('')
  const selected = new Set(expectedNodes)
  const matched: string[] = []
  const bytes = 3_000_000
  let count = 0,
    remaining = bytes,
    truncated = false

  const freezeNode = (source: Element, depth: number): Element | undefined => {
    // 仅创建全新的静态几何图标。SVG 原始节点及其属性、动画、脚本和引用都不进入快照。
    if (source.localName === 'svg' && remaining >= 4096 && count < 23990) {
      const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const bounds = source.getBoundingClientRect()
      icon.setAttribute('width', String(Math.round(bounds.width)))
      icon.setAttribute('height', String(Math.round(bounds.height)))
      for (const path of source.querySelectorAll('path[d]')) {
        if (icon.childElementCount >= 6) break
        const d = iconPath(path)
        if (!d) continue
        const shape = doc.createElementNS(icon.namespaceURI, 'path')
        shape.setAttribute('d', d)
        icon.append(shape)
      }
      if (!icon.childElementCount) return
      remaining -= encoder.encode(icon.outerHTML).length
      count += icon.childElementCount + 1
      return icon
    }
    if (
      unsafeTag.test(source.localName) ||
      isSensitive(source) ||
      source.matches('[contenteditable]')
    )
      return
    // 预算保护：最大深度 96 层、最多 24,000 个元素、剩余字节不少于 256B
    if (depth > 96 || count >= 24000 || remaining < 256) {
      truncated = true
      return
    }
    const tag = /^[a-z][\w-]*$/i.test(source.localName) ? source.localName : 'div'
    const copy = doc.createElement(tag)
    const id = String(++count)
    copy.setAttribute('data-ra-id', id)
    if (selected.has(source)) matched.push(id)
    for (const { name, value } of source.attributes) {
      if (
        !attribute.test(name) ||
        forbidden.test(name) ||
        value.length > 512 ||
        /https?:|javascript:|data:|[<>]/i.test(value)
      )
        continue
      if (
        name === 'class' ||
        name === 'id' ||
        name === 'role' ||
        name.startsWith('data-') ||
        name.startsWith('aria-')
      )
        copy.setAttribute(name, value)
      else copy.setAttribute(name, safeText(value))
    }
    if (tag === 'a' && source.hasAttribute('href')) {
      // 仅保留通过公开路径检查且剥离查询串/片段后的 href；私密链接统一退化为 '#'
      const path = publicDestination(source)
        ? source.getAttribute('href')!.trim().split(/[?#]/)[0]
        : '#'
      copy.setAttribute('href', path)
    }
    const style = getComputedStyle(source)
    if (style.display === 'none') copy.hidden = true
    else if (style.visibility === 'hidden' || style.opacity === '0')
      copy.style.visibility = 'hidden'
    else if (['flex', 'inline-flex', 'grid', 'contents'].includes(style.display)) {
      copy.style.display = style.display
      if (style.display === 'grid')
        copy.style.gridTemplateColumns = style.gridTemplateColumns.slice(0, 300)
      if (style.display.includes('flex')) copy.style.flexFlow = style.flexFlow
    }
    if (['img', 'video', 'canvas'].includes(tag) || !source.childNodes.length) {
      copy.style.width = style.width
      copy.style.height = style.height
    }
    if (source === popupPanel) {
      const rect = popupBounds(source) ?? source.getBoundingClientRect()
      copy.style.boxSizing = 'border-box'
      copy.style.width = rect.width + 'px'
      copy.style.height = rect.height + 'px'
      copy.style.overflow = 'hidden'
    }
    // 网格跨行以及响应式样式不会随页面快照保留。只冻结该组的直接同级布局，
    // 让实验室在不同宽度下仍能核对同一批卡位。
    if (layoutParent && (layoutParent === source || source.parentElement === layoutParent)) {
      const rect = source.getBoundingClientRect()
      const area = layoutParent.getBoundingClientRect()
      copy.style.boxSizing = 'border-box'
      copy.style.width = rect.width + 'px'
      copy.style.height = rect.height + 'px'
      copy.style.margin = '0'
      if (source === layoutParent) {
        copy.style.position = 'relative'
        copy.style.display = 'block'
      } else {
        copy.style.position = 'absolute'
        copy.style.left = rect.left - area.left + 'px'
        copy.style.top = rect.top - area.top + 'px'
        copy.style.overflow = 'hidden'
      }
    }
    remaining -= encoder.encode(copy.outerHTML).length
    for (const child of source.childNodes) {
      if (remaining < 256 || count >= 24000) {
        truncated = true
        break
      }
      if (child.nodeType === 3) {
        const raw = child.textContent ?? ''
        if (raw.length > 2048) truncated = true
        // 文本节点内对邮箱与 8 位以上长数字（如手机号/订单号）执行就地脱敏，并限制单段 2048 字符
        const text = raw.replace(/[\w.+-]+@[\w.-]+|\d{8,}/g, '[脱敏]').slice(0, 2048)
        remaining -= encoder.encode(text).length
        copy.append(text)
      }
      if (child instanceof Element) {
        const item = freezeNode(child, depth + 1)
        if (item) copy.append(item)
      }
    }
    return copy
  }
  if (root === document) {
    if (document.body) {
      const body = freezeNode(document.body, 0)
      if (body) doc.body.replaceWith(body)
    }
  } else {
    for (const child of root.children) {
      const captured = freezeNode(child, 0)
      if (captured) doc.body.append(captured)
    }
  }
  if (matched.length !== expectedNodes.length) truncated = true
  return {
    html: doc.body.outerHTML,
    expected: matched,
    count,
    truncated,
    localRoot: window !== parent || root !== document,
  }
}

/**
 * 采集指定指纹当前在文档中的离线静态快照与目标视口矩形（供桌面端截取局部图和离线回放验证）。
 *
 * @param adapter 本地 DOM 匹配适配器
 * @param fp 可选的待取证指纹；若提供则先执行验证查询并标记 `expected` 节点
 * @param clicked 可选的最近一次点选节点，用作首选矩形锚点或回退锚点
 * @returns 包含脱敏静态 HTML、期望节点 ID、页面 URL、目标矩形与 SDK 版本的快照对象
 */
export function snapshot(adapter: LocalRootAdapter, fp?: RuleBundle, clicked?: Element): Snapshot {
  const plan = fp && compile(fp)
  const root = localRoot(plan?.bundle.scope)
  const result = plan && adapter.query(plan, 'verify')
  const targets =
    result?.decision === 'matched'
      ? result.targets.map((ref) => adapter.resolve(ref)).filter((el): el is Element => !!el)
      : []
  const selected = targets.find((el) => el === clicked) ?? targets[0] ?? clicked
  const layout = fp?.schemaVersion === 1 ? fp.target.layoutGroup : undefined
  const popup = fp?.schemaVersion === 1 ? fp.target.popup : undefined
  const popupPanel =
    popup && fp?.schemaVersion === 1 && fp.region
      ? locatePopup(root, popup, fp.region.css).panel
      : undefined
  const box = layout ? layoutBounds(targets) : selected?.getBoundingClientRect()
  const rect = box && { x: box.left, y: box.top, width: box.width, height: box.height }
  return {
    ...freeze(root, targets, layout && targets[0]?.parentElement, popupPanel),
    url: location.href,
    rect,
    sdkVersion,
  }
}

/**
 * 为单个 DOM 元素生成经过敏感过滤与脱敏处理的可读标签，用于预览报告展示。
 *
 * @param el 目标元素
 * @returns 脱敏后的展示名称（敏感控件统一返回 `[脱敏]`）
 */
function readableLabel(el: Element) {
  if (isSensitive(el)) return '[脱敏]'
  if (el.matches('a[href],[role=link]'))
    return safeText(mediaLabel(el) ?? accessibleName(el)) || el.localName
  return safeText(accessibleName(el)) || el.localName
}

/**
 * 将 `@re-anchor/matcher` 的底层 `MatchResult` 转化为面向宿主/工作台的详尽可读证据报告，
 * 附带脱敏标签、业务行键标识、离线快照 `data-ra-id` 列表及各候选打分诊断。
 *
 * @param result SDK 返回的原始匹配结果
 * @param adapter 用于将不透明节点令牌反解为真实 DOM 节点的适配器
 * @param fingerprint 本次匹配使用的指纹对象
 * @returns 含结构化 `report` 与已解析真实 DOM 元素数组 `nodes` 的结果对
 */
export function describe(result: MatchResult, adapter: LocalRootAdapter, fingerprint: RuleBundle) {
  const labels: string[] = [],
    items: string[] = [],
    nodes: Element[] = [],
    actual: string[] = []
  const isV1 = fingerprint.schemaVersion === 1
  const units = isV1 ? fingerprint.units : undefined
  const areaRule = isV1 && isAreaRule(fingerprint)
  for (const ref of result.targets) {
    const el = adapter.resolve(ref)
    if (!el) continue
    // 整块区域规则不拼出内部子条目文案，避免动态列表更新造成报告噪声或泄露业务内容
    const label = areaRule
      ? (result.targets.length === 1 && fingerprint.region?.heading?.equals) || '整块区域'
      : readableLabel(el)
    const key = units?.unitKey && el.closest(units.css)?.getAttribute(units.unitKey)
    labels.push(label)
    items.push(key || label)
    nodes.push(el)
    if (el.hasAttribute('data-ra-id')) actual.push(el.getAttribute('data-ra-id')!)
  }
  const diagnostics = result.verification?.candidates?.map(({ ref, ...scores }) => {
    const node = adapter.resolve(ref)
    return {
      ...scores,
      key: node?.getAttribute('data-ra-id') ?? ref.token,
      label: node ? (areaRule ? '整块区域' : readableLabel(node)) : '',
    }
  })
  const report = {
    ...result,
    labels,
    items,
    actual,
    diagnostics,
    count: result.targets.length,
    rawCount: result.verification?.rawCount ?? 0,
  }
  return { report, nodes }
}
