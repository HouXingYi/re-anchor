/**
 * @file 语义特征、无文字 SVG 图标路径与表格行条件筛选候选生成器。
 *
 * 上下游位置：
 * - 上游：由 `picker/picker.ts`（单控件补充静态标题或语义消歧）与 `discovery/resolve-groups.ts`
 *   （批量解析表格条件行、前 N 项、跨同类区域消歧与无文字图标按钮）调用。
 * - 下游：依赖 `locator/anchors.ts`、`discovery/controls.ts`、`discovery/headings.ts` 与
 *   `@re-anchor/matcher` 的 `resolveRegion`，所有产出均需通过 `locator/strategies.ts` 的 `agrees` 逐节点核验。
 */
import {
  accessibleName,
  roleOf,
  resolveRegion,
  type DomRoot,
  type FingerprintV1,
  type LocalRootAdapter,
  type RowField,
} from '@re-anchor/matcher'
import { anchor, attr, shadowPath, simpleClass } from './anchors'
import { iconPath, safeText } from '../discovery/controls'
import { moduleHeading } from '../discovery/headings'
import { agrees, type Candidate } from './strategies'

/** 指纹中区域定位描述的类型别名。 */
type Region = NonNullable<FingerprintV1['region']>

/** 语义区域回溯时认可的公共祖先地标选择器。 */
const landmark =
  'section,nav,aside,header,footer,table,article,[role=region],[role=toolbar],[role=dialog],[role=navigation]'

/**
 * 为一组目标元素查找包含它们的最小唯一语义公共区域：
 * 依次尝试 `aria-label`、局部模块标题（`moduleHeading`）与稳定 `anchor()`，并用 `resolveRegion` 验证唯一命中；
 * 找不到唯一区域时交由整组校验，绝不借用元素的绝对序号。
 *
 * @param elements 同一分组下的全部目标元素
 * @returns 通过唯一性校验的区域描述；找不到唯一语义祖先时返回 `undefined`
 */
function commonRegion(elements: Element[]) {
  const root = elements[0].getRootNode() as DomRoot
  for (
    let parent = elements[0].parentElement?.closest(landmark);
    parent;
    parent = parent.parentElement?.closest(landmark)
  ) {
    if (!elements.every((el) => parent!.contains(el))) continue
    const tag = CSS.escape(parent.localName)
    const options: Region[] = []
    const aria = parent.getAttribute('aria-label')
    if (aria && safeText(aria) === aria)
      options.push({ css: tag + attr('aria-label', aria), cardinality: 'one' })
    const title = moduleHeading(parent)
    if (title)
      options.push({
        css: tag,
        cardinality: 'one',
        heading: { css: title.css, equals: title.equals },
      })
    try {
      options.push({ css: anchor(parent), cardinality: 'one' })
    } catch {
      // 可能有多张结构相同的表格，继续尝试所属模块的标题。
    }
    for (const region of options) {
      const result = resolveRegion(root, region)
      if ('area' in result && result.area === parent) return region
    }
  }
}

/**
 * 识别同一 `<tbody>` 内所选表格行的共同字段条件（最多支持 4 列联合 `and` 筛选）：
 * - 仅提取被用户自然语言意图明确印证、无脱敏占位符、不含交互控件且在所有已选行中取值完全一致的单元格；
 * - 若同时存在用户请求的“前 N 项”（`take`）和行字段条件，当前协议无法同时表达，直接抛出 `UNVERIFIED` 拒绝，
 *   防止悄悄丢弃过滤条件导致扩大为无条件屏蔽。
 *
 * @param elements 同一同构分组中的全部控件元素
 * @param intent 用户自然语言意图
 * @param repeated 用户是否明确要求“每行/前 N 行”重复语义
 * @param take 可选的“前 N 项”数量限制
 * @returns 包含 `units` 及可选 `condition`/`mode` 的表格行定位片段；不适用时返回 `undefined`
 */
export function tableSelection(
  elements: Element[],
  intent: string,
  repeated: boolean,
  take?: number,
) {
  const rows = elements.map((el) => el.closest('tr'))
  const first = rows[0]
  if (
    !first ||
    !first.parentElement?.matches('tbody') ||
    !rows.every((row) => row?.parentElement === first.parentElement)
  )
    return
  const conditions: RowField[] = []
  for (const cell of first.cells) {
    const value = safeText(cell.innerText)
    if (
      !value ||
      value.includes('[脱敏]') ||
      !intent.includes(value) ||
      cell.querySelector('button,input,a,[role=button]')
    )
      continue
    const css = ':scope > ' + cell.localName + ':nth-child(' + (cell.cellIndex + 1) + ')'
    if (
      rows.every((row) => safeText(row!.querySelector<HTMLElement>(css)?.innerText ?? '') === value)
    )
      conditions.push({ css, op: 'equals', value })
  }
  // 前 N 与行条件不能同时表达。必须在原生和语义候选分流前拒绝，避免条件失效后仍屏蔽。
  if (take && conditions.length) throw Error('UNVERIFIED')
  const [firstField, ...rest] = conditions
  // 限制最多 4 个字段联合条件（firstField + rest.length <= 3），且单行无条件非重复意图不强行套用逐行模板
  if (rest.length > 3 || (!firstField && elements.length === 1 && !repeated)) return
  const condition = firstField && { ...firstField, ...(rest.length && { and: rest }) }
  return {
    units: { css: 'tbody > tr' },
    ...(condition && { condition, mode: 'condition' as const }),
  }
}

/**
 * 基于控件共享的静态特征（依次优先：共同 `title` 属性 -> 共同可访问名称 -> 安全 SVG `<path d>` 形状）
 * 结合唯一语义公共区域与可选表格行条件生成附加候选指纹，并逐节点通过 `agrees` 核验。
 * 若跨操作栏存在同名冲突，再追加控件稳定的局部 `simpleClass` 做二次消歧复核。
 *
 * @param elements 同构目标元素列表（非链接）
 * @param intent 用户意图文本
 * @param adapter 本地 DOM 匹配适配器
 * @param take 可选的“前 N 项”前缀限制
 * @param row 预先计算的表格行条件结果（缺省时自动调用 `tableSelection`）
 * @returns 通过逐节点核验的语义候选；无稳定共同特征或无法唯一核验时返回 `undefined`
 */
// 附加候选同样要逐节点核对 SDK 的直接匹配结果。AI 只负责指明哪些节点需要合并。
export function semanticCandidate(
  elements: Element[],
  intent: string,
  adapter: LocalRootAdapter,
  take?: number,
  row = tableSelection(elements, intent, !!take, take),
): Candidate | undefined {
  const first = elements[0]
  if (!first || first.matches('a[href],[role=link]')) return
  const role = roleOf(first)
  if (!elements.every((el) => el.localName === first.localName && roleOf(el) === role)) return
  const region = commonRegion(elements)
  if (take && (!region || (!row && elements.length < 2))) return
  const tag = CSS.escape(first.localName)
  const name = safeText(accessibleName(first))
  const title = first.getAttribute('title')
  const path = first.querySelector('svg path[d]')
  const d = path && iconPath(path)
  const must: FingerprintV1['target']['must'] = [
    { kind: 'role', equals: role },
    { kind: 'visible', equals: true },
  ]
  let css = tag
  if (
    title &&
    safeText(title) === title &&
    elements.every((el) => el.getAttribute('title') === title)
  ) {
    css += attr('title', title)
  } else if (
    name &&
    !name.includes('[脱敏]') &&
    elements.every((el) => accessibleName(el) === name)
  ) {
    must.push({ kind: 'name', equals: name })
    if (first.getAttribute('aria-label') === name) css += attr('aria-label', name)
  } else if (d) {
    css += ':has(svg path' + attr('d', d) + ')'
  } else if (
    !first.matches('[role=combobox]') &&
    elements.every((el) => el.querySelectorAll('[role=combobox]').length === 1)
  ) {
    css += ':has([role="combobox"])'
  } else return
  must.push({ kind: 'self', css })
  const fingerprint: FingerprintV1 = {
    schemaVersion: 1,
    enginePolicy: 'dom-v1',
    scope: { origin: location.origin, pathPrefix: location.pathname, roots: shadowPath(first) },
    intent: intent.trim().slice(0, 4096) || '定位「' + (title || name || role) + '」',
    ...(region && { region }),
    ...row,
    target: {
      cardinality: row ? 'onePerUnit' : elements.length > 1 ? 'many' : 'one',
      ...(take && { take }),
      css: [css],
      must,
      exclude: [],
      signals: [],
    },
    verify: {
      ready: region ? 'regionVisible' : 'documentReady',
      coverage: row ? 'eachUnit' : 'target',
      empty: 'reject',
    },
  }
  const candidate = {
    fingerprint,
    count: elements.length,
    name: take
      ? '前 ' + take + ' 项'
      : row?.condition
        ? '按行内条件匹配'
        : row
          ? '每行一个'
          : d && !name
            ? '按图标形状匹配'
            : '按控件与所属区域匹配',
    explanation: take
      ? '按所属区域的文档顺序核对，不足指定数量时停止匹配。'
      : row?.condition
        ? '逐行核对字段，所有条件同时满足时才选中。'
        : '在所属区域逐个验证控件，页面中的排序变化不会改变选择。',
  }
  const expected = new Set(elements)
  if (agrees(candidate, adapter, expected)) return candidate
  // 页面在不同操作栏复用了相同标题时，再尝试该控件稳定的局部样式。
  const cls = simpleClass(first)
  if (!cls || !elements.every((el) => el.classList.contains(cls))) return
  const specific = css + '.' + CSS.escape(cls)
  fingerprint.target.css = [specific]
  must.push({ kind: 'self', css: specific })
  return agrees(candidate, adapter, expected) ? candidate : undefined
}
