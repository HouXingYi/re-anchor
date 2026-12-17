/**
 * @file 通用元素指纹生成器，识别业务行键、重复列表行结构与软特征信号，产出单项与“每行一个”基础候选。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`、`discovery/resolve-groups.ts` 与 `locator/structural-control.ts` 调用。
 * - 下游：依赖 `locator/anchors.ts` 生成容器/控件稳定锚点与 Open Shadow 路径、
 *   `discovery/controls.ts` 执行敏感控件阻断与脱敏，并将链接类目标委托给 `discovery/links.ts`（`linkCandidates`）。
 */
import {
  accessibleName,
  roleOf,
  type DomRoot,
  type FingerprintV1,
  type Signal,
} from '@re-anchor/matcher'
import {
  actionKeys,
  anchor,
  attr,
  dataKey,
  safeAttr,
  shadowPath,
  simpleClass,
  stableId,
} from './anchors'
import { isSensitive, safeText } from '../discovery/controls'
import { linkCandidates, mediaLabel } from '../discovery/links'
import type { Candidate } from './strategies'

/** 读取当前文档的 `origin` 与 `pathname`，作为指纹作用域的基础路径信息。 */
const pathOrigin = () => ({ origin: location.origin, pathPrefix: location.pathname })

/**
 * 沿父链探测控件是否位于具备“安全唯一业务行键”（如 `data-item="A"`）的行级结构内：
 * - 校验同父容器下拥有该属性的同级行之间键值互不重复（保证可作为行身份 `unitKey`）；
 * - 优先为父容器生成唯一 `regionCss`；若父容器无独立锚点，则要求该属性在当前 DOM 根下仅出现在这批行上；
 * - 尽量用语义行标签（`article`/`tr`/`li`）作为 `units.css`，防止后续某行临时缺少该属性时被漏检。
 *
 * @param el 目标控件元素
 * @returns 业务行上下文（行节点、区域锚点、属性名/值、行选择器）；不存在时返回 `undefined`
 */
function rowContext(el: Element) {
  for (let row = el.parentElement; row?.parentElement; row = row.parentElement) {
    const container: Element = row.parentElement
    for (const { name, value } of Array.from(row.attributes)) {
      if (!dataKey(name) || !safeAttr(value)) continue
      const css = '[' + name + ']'
      const peers = [...container.children].filter((child) => child.hasAttribute(name))
      if (peers.length < 2 && !row.matches('article,tr,li,[role="row"],[role="listitem"],.row'))
        continue
      if (new Set(peers.map((peer) => peer.getAttribute(name))).size !== peers.length) continue
      let regionCss: string | undefined
      try {
        regionCss = anchor(container)
      } catch {
        const all = (el.getRootNode() as DomRoot).querySelectorAll(css)
        if (all.length !== peers.length) continue
      }
      // 尽量通过语义标签识别行，避免某行缺少身份属性时漏掉该行。
      const tag = row.localName
      const byTag =
        regionCss &&
        row.matches('article,tr,li') &&
        container.querySelectorAll(tag).length === peers.length &&
        peers.every((peer) => peer.localName === tag)
      return { row, regionCss, key: name, value, css: byTag ? tag : css }
    }
  }
}

/**
 * 为目标控件抽取用于改版降级比对与冲突检测的多维软信号（名称、操作属性、行类名、标签、稳定 ID），
 * 至少具备 2 条信号才启用打分，避免单一弱特征误判。
 *
 * @param el 目标控件元素
 * @param label 脱敏后的展示名称
 * @param action 命中的安全操作属性名
 * @param row 可选的所属业务行节点
 * @returns 软特征信号数组（不足 2 条时返回空数组）
 */
function extractSignals(el: Element, label: string, action?: string, row?: Element) {
  const signals: Signal[] = []
  if (label && !label.includes('[脱敏]')) signals.push({ kind: 'name', equals: label, weight: 4 })
  if (action)
    signals.push({ kind: 'attribute', name: action, equals: el.getAttribute(action)!, weight: 3 })
  const rowClass = row && simpleClass(row)
  if (rowClass) signals.push({ kind: 'ancestor', css: '.' + CSS.escape(rowClass), weight: 3 })
  if (signals.length < 2) signals.push({ kind: 'tag', equals: el.localName, weight: 2 })
  if (signals.length < 2 && stableId(el.id))
    signals.push({ kind: 'attribute', name: 'id', equals: el.id, weight: 2 })

  return signals.length >= 2 ? signals : []
}

/**
 * 生成单个控件的局部 CSS 选择器：
 * - 非行内独立控件优先调用 `anchor(el)` 获取全局稳定锚点；
 * - 位于重复行内的控件仅取相对行内可复用的 `tag.class`、操作属性或纯标签名，便于推广到每一行。
 *
 * @param el 目标控件元素
 * @param inRow 是否处于重复行结构中
 * @param action 可选的安全操作属性名
 * @returns 控件选择器片段
 */
function controlSelector(el: Element, inRow: boolean, action?: string) {
  if (!inRow) {
    try {
      return anchor(el)
    } catch {
      return el.localName
    }
  }
  const cls = simpleClass(el)
  if (cls) return el.localName + '.' + CSS.escape(cls)
  if (action) return attr(action, el.getAttribute(action)!)
  return el.localName
}

/**
 * 基于单项指纹构造“每行一个”（`onePerUnit`）动态规则候选：
 * 剔除采集时的具体行身份（`identity`），切换覆盖率校验为 `eachUnit` 并配置空态证据选择器，
 * 使列表新增行自动受控且空列表不会误报失效。
 *
 * @param single 单项基础指纹
 * @param title 控件展示名
 * @param rowSelector 行容器选择器
 * @param control 行内控件选择器
 * @returns “每行一个”候选方案
 */
function groupCandidate(
  single: FingerprintV1,
  title: string,
  rowSelector: string,
  control: string,
): Candidate {
  // 逐行语义必须去掉采集时的具体行键，否则新增行永远无法入选。
  const group = structuredClone(single)
  delete group.identity
  group.intent = '当前区域每行的「' + title + '」，包含新增行，排除其他区域'
  group.target.cardinality = 'onePerUnit'
  group.target.css = [[single.region?.css, rowSelector, control].filter(Boolean).join(' ')]
  group.verify = {
    ...group.verify,
    coverage: 'eachUnit',
    empty: 'requireEvidence',
    emptyCss: '.empty,[data-empty="true"]',
  }
  return {
    name: '每行一个',
    fingerprint: group,
    explanation: '按当前行集合逐项核对，自动包含新增行。',
  }
}

/**
 * 为单个非敏感元素生成初始指纹与基础候选列表：
 * - 敏感控件立即抛出 `SENSITIVE_CONTROL`；
 * - 链接元素（`a[href]` / `[role=link]`）交由 `linkCandidates` 生成封面/公开路径单项及同区同类整组方案；
 * - 普通控件产出“指定元素”单项方案；若检测到带业务行键的重复行，或检测到位于唯一父容器内的无行键重复行
 *   （`tr`/`article`/`li` 等），额外补充“每行一个”动态候选。
 *
 * @param el 目标 DOM 元素
 * @returns 主指纹、基础候选列表、中文意图与结构摘要
 */
export function generate(el: Element) {
  if (isSensitive(el)) throw Error('SENSITIVE_CONTROL')
  const isLink = el.matches('a[href],[role=link]')
  const label = safeText((isLink ? mediaLabel(el) : undefined) ?? accessibleName(el))
  const role = roleOf(el)
  const title = label || role
  const roots = shadowPath(el)
  const action = actionKeys.find((key) => safeAttr(el.getAttribute(key) || ''))
  const context = rowContext(el)
  const css = isLink ? el.localName : controlSelector(el, !!context, action)
  const selector = context
    ? [context.regionCss, attr(context.key, context.value), css].filter(Boolean).join(' ')
    : css
  const region = context?.regionCss
    ? { css: context.regionCss, cardinality: 'one' as const }
    : undefined
  const single: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    intent: '定位' + (context ? '指定行的' : '') + '「' + title + '」',
    scope: { ...pathOrigin(), roots },
    ...(region && { region }),
    ...(context && {
      units: { css: context.css, unitKey: context.key },
      identity: { kind: 'unitKeyEquals', key: context.key, expected: context.value },
    }),
    target: {
      cardinality: 'one',
      css: [selector],
      must: [{ kind: 'role', equals: role }],
      signals: extractSignals(el, label, action, context?.row),
      exclude: [],
    },
    verify: {
      ready: region ? 'regionVisible' : 'documentReady',
      coverage: context ? 'specifiedUnit' : 'target',
      empty: 'reject',
    },
  }
  if (isLink) {
    const candidates = linkCandidates(el, single, label)
    const fingerprint = candidates[0]?.fingerprint ?? single
    return {
      intent: fingerprint.intent,
      fingerprint,
      candidates,
      summary: '链接，按区域、控件结构和可核验的页面特征定位。',
    }
  }
  const candidates: Candidate[] = [
    {
      name: '指定元素',
      fingerprint: single,
      explanation: context
        ? '按行标识锁定单项，换序后仍核对原对象。'
        : '依靠当前页面、角色和局部特征识别。',
    },
  ]
  if (context) candidates.push(groupCandidate(single, title, context.css, css))
  else {
    // 无业务行键的常规表格/列表：若父容器可唯一锚定且含多行同类子元素，同样生成“每行一个”候选
    const unit = el.parentElement?.closest('tr,article,li,[role=row],[role=listitem]')
    const container = unit?.parentElement
    if (unit && container) {
      const kind = unit.localName
      const siblings = [...container.children].filter((row) => row.localName === kind)
      if (siblings.length > 1) {
        try {
          const regionCss = anchor(container)
          const scoped: FingerprintV1 = {
            ...single,
            region: { css: regionCss, cardinality: 'one' },
            units: { css: kind },
            verify: { ...single.verify, ready: 'regionVisible' },
          }
          candidates.push(groupCandidate(scoped, title, kind, controlSelector(el, true, action)))
        } catch {
          // 多个列表无法区分时不把同名控件跨区域合并。
        }
      }
    }
  }
  return {
    intent: single.intent,
    fingerprint: single,
    candidates,
    summary: '控件角色 ' + role + (context ? '，存在按业务属性区分的行结构' : '，尚未识别重复行'),
  }
}
