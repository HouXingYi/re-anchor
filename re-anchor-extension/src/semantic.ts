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
import { iconPath, safeText } from './controls'
import { moduleHeading } from './headings'
import { agrees, type Candidate } from './strategies'

type Region = NonNullable<FingerprintV1['region']>
const landmark =
  'section,nav,aside,header,footer,table,article,[role=region],[role=toolbar],[role=dialog],[role=navigation]'

/** 标题、可访问名称优先。没有唯一上下文就交给整组校验，不借用元素所在的绝对序号。 */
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

/** 行号会变。只提取用户描述能印证、且所有已选行一致的字段值。 */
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
  if (rest.length > 3 || (!firstField && elements.length === 1 && !repeated)) return
  const condition = firstField && { ...firstField, ...(rest.length && { and: rest }) }
  return {
    units: { css: 'tbody > tr' },
    ...(condition && { condition, mode: 'condition' as const }),
  }
}

/** 附加候选同样要逐节点核对 SDK 的直接匹配结果。AI 只负责指明哪些节点需要合并。 */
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
