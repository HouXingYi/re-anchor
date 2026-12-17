import {
  isTokenIdent,
  isTokenOpenSquare,
  isTokenWhiteSpaceOrComment,
  tokenize,
} from '@csstools/css-tokenizer'
import type { Feature, FingerprintV1, Plan, RowField } from './types.js'

export const sdkVersion = '0.3.0'
export class MatcherError extends Error {
  constructor(
    public readonly code: string,
    detail: string,
  ) {
    super(code + ': ' + detail)
    this.name = 'MatcherError'
  }
}

function assert(value: unknown, field: string): asserts value {
  if (!value) throw new MatcherError('INVALID_FINGERPRINT', field)
}

function shape(object: unknown, keys: string[]) {
  assert(object && typeof object === 'object' && !Array.isArray(object), keys.join(','))
  for (const key of Object.keys(object)) assert(keys.includes(key), 'unknown field ' + key)
}
function text(value: string, max = 2048) {
  assert(
    typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    'missing or invalid text',
  )
}
function list(value: unknown, limit = 32) {
  assert(Array.isArray(value) && value.length <= limit, 'invalid list')
}
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) frozen(child)
    Object.freeze(value)
  }
  return value
}

// 可见性、可访问名称和角色会受这些属性影响，选择器中提到的其他属性在编译时补充。
const defaultAttributes = [
  'id',
  'class',
  'hidden',
  'style',
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-hidden',
  'aria-busy',
  'aria-rowcount',
  'aria-owns',
  'aria-disabled',
  'aria-selected',
  'aria-checked',
  'aria-expanded',
  'title',
  'alt',
  'value',
  'type',
  'disabled',
  'for',
  'inert',
  'href',
  'checked',
  'selected',
  'multiple',
  'open',
  'contenteditable',
  'placeholder',
  'name',
  'size',
  'list',
  'required',
  'readonly',
]

// 只在编译时收集观察依赖。CSS 的有效性及实际匹配仍由所在文档的浏览器引擎判断。
function collectSelectorAttributes(css: string, attributes: Set<string>) {
  if (!css.includes('[')) return
  const tokens = tokenize({ css }).filter((token) => !isTokenWhiteSpaceOrComment(token))
  for (const [index, token] of tokens.entries()) {
    if (!isTokenOpenSquare(token)) continue
    // MutationRecord.attributeName 使用本地名称。跳过 [|attr]、[*|attr] 的
    // 命名空间部分，同时区分属性运算符 [lang|="en"]。
    let name = tokens[index + 1]
    if (name?.[1] === '|') name = tokens[index + 2]
    else if (tokens[index + 2]?.[1] === '|' && isTokenIdent(tokens[index + 3])) {
      name = tokens[index + 3]
    }
    if (isTokenIdent(name)) attributes.add(name[4].value.toLowerCase())
  }
}

function createValidator() {
  const attributes = new Set(defaultAttributes)
  const selectors = new Set<string>()
  function css(s: string) {
    text(s)
    selectors.add(s)
  }
  function attribute(name: string) {
    text(name, 100)
    assert(/^[a-z_][\w:.-]*$/i.test(name), 'attribute name')
    attributes.add(name.toLowerCase())
  }
  let featureCount = 0
  function feature(f: Feature, weighted = false, depth = 0) {
    assert(f && ++featureCount <= 100 && depth < 5, 'feature complexity')
    const fields = weighted ? ['kind', 'weight'] : ['kind']
    switch (f.kind) {
      case 'role':
      case 'text':
      case 'tag':
      case 'name':
        shape(f, [...fields, 'equals'])
        text(f.equals)
        break
      case 'attribute':
        shape(f, [...fields, 'name', 'equals'])
        attribute(f.name)
        text(f.equals)
        break
      case 'self':
      case 'ancestor':
      case 'descendant':
      case 'layoutDescendant':
      case 'adjacent':
        shape(f, [...fields, 'css'])
        css(f.css)
        break
      case 'visible':
        shape(f, [...fields, 'equals'])
        assert(typeof f.equals === 'boolean', 'visible')
        break
      case 'any':
      case 'all':
        shape(f, [...fields, 'conditions'])
        list(f.conditions)
        assert(f.conditions.length, 'empty condition group')
        f.conditions.forEach((c) => feature(c, false, depth + 1))
        break
      case 'not':
        shape(f, [...fields, 'condition'])
        feature(f.condition, false, depth + 1)
        break
      default:
        throw new MatcherError('INVALID_FINGERPRINT', 'unknown feature')
    }
  }

  return { css, attribute, feature, attributes, selectors }
}
type Validator = ReturnType<typeof createValidator>

function validateScope(
  { scope, region, units }: FingerprintV1,
  { css, attribute, feature }: Validator,
) {
  shape(scope, ['origin', 'pathPrefix', 'roots'])
  text(scope.origin)
  text(scope.pathPrefix)
  assert(scope.pathPrefix.startsWith('/'), 'pathPrefix')
  list(scope.roots, 16)
  for (const hop of scope.roots) {
    assert(hop && ['frame', 'openShadow'].includes(hop.kind), 'root hop')
    shape(hop, hop.kind === 'frame' ? ['kind', 'host', 'origin', 'pathHint'] : ['kind', 'host'])
    shape(hop.host, ['css'])
    css(hop.host.css)
    if (hop.kind === 'frame') {
      text(hop.origin)
      if (hop.pathHint !== undefined) text(hop.pathHint)
    }
  }
  if (region !== undefined) {
    shape(region, ['css', 'cardinality', 'heading'])
    css(region.css)
    assert(region.cardinality === 'one', 'region.cardinality')
    if (region.heading !== undefined) {
      shape(region.heading, ['css', 'equals'])
      css(region.heading.css)
      text(region.heading.equals, 80)
    }
  }
  if (units !== undefined) {
    shape(units, ['css', 'unitKey', 'must'])
    css(units.css)
    if (units.unitKey !== undefined) attribute(units.unitKey)
    if (units.must !== undefined) {
      list(units.must)
      units.must.forEach((f) => feature(f))
    }
  }
}

function validateTarget(target: FingerprintV1['target'], { css, feature, attribute }: Validator) {
  shape(target, [
    'cardinality',
    'css',
    'must',
    'exclude',
    'signals',
    'layoutGroup',
    'popup',
    'take',
  ])
  if (target.popup !== undefined) {
    const popup = target.popup
    shape(popup, ['triggerCss', 'relation', 'containerCss'])
    css(popup.triggerCss)
    if (popup.relation === 'container') css(popup.containerCss)
    else {
      assert(popup.relation === 'idref' && !('containerCss' in popup), 'popup.relation')
      for (const name of ['aria-controls', 'aria-owns', 'popovertarget']) attribute(name)
    }
    attribute('aria-modal')
    attribute('autocomplete')
    assert(target.cardinality === 'one' && !target.layoutGroup, 'popup.cardinality')
  }
  if (target.layoutGroup !== undefined) {
    const group = target.layoutGroup
    shape(group, ['anchorCss', 'side', 'rows', 'columns', 'row', 'column', 'cells'])
    css(group.anchorCss)
    assert(target.cardinality === 'many', 'layoutGroup.cardinality')
    assert(group.side === 'left' || group.side === 'right', 'layoutGroup.side')
    for (const size of [group.rows, group.columns])
      assert(Number.isInteger(size) && size >= 2 && size <= 6, 'layoutGroup.size')
    for (const [position, size] of [
      [group.row, group.rows],
      [group.column, group.columns],
    ] as const)
      if (position !== undefined)
        assert(
          Number.isInteger(position) && position >= 1 && position <= size,
          'layoutGroup.position',
        )
    if (group.cells !== undefined) {
      list(group.cells, group.rows * group.columns)
      assert(
        group.cells.length > 0 && !('row' in group) && !('column' in group),
        'layoutGroup.cells',
      )
      const seen = new Set<number>()
      for (const cell of group.cells) {
        shape(cell, ['row', 'column'])
        const { row, column } = cell
        assert(
          Number.isInteger(row) &&
            row >= 1 &&
            row <= group.rows &&
            Number.isInteger(column) &&
            column >= 1 &&
            column <= group.columns,
          'layoutGroup.cell',
        )
        const index = (row - 1) * group.columns + column - 1
        assert(!seen.has(index), 'layoutGroup.duplicateCell')
        seen.add(index)
      }
    }
  }
  assert(['one', 'many', 'onePerUnit'].includes(target.cardinality), 'target.cardinality')
  list(target.css, 12)
  assert(target.css.length, 'target.css')
  target.css.forEach(css)
  list(target.must)
  list(target.exclude)
  list(target.signals)
  for (const f of [...target.must, ...target.exclude]) feature(f)
  for (const signal of target.signals) {
    feature(signal, true)
    assert(
      Number.isFinite(signal.weight) && signal.weight > 0 && signal.weight <= 1000,
      'signal.weight',
    )
  }
}

function validateCoverage(
  { verify, identity, units, target }: FingerprintV1,
  { css, attribute }: Validator,
) {
  shape(verify, ['ready', 'readyCss', 'coverage', 'empty', 'emptyCss'])
  assert(['regionVisible', 'documentReady'].includes(verify.ready), 'verify.ready')
  assert(['requireEvidence', 'reject'].includes(verify.empty), 'verify.empty')
  if (verify.readyCss !== undefined) css(verify.readyCss)
  if (verify.emptyCss !== undefined) css(verify.emptyCss)
  if (identity !== undefined) {
    shape(identity, ['kind', 'key', 'expected'])
    text(identity.expected)
    attribute(identity.key)
    assert(
      identity.kind === 'unitKeyEquals' &&
        identity.key === units?.unitKey &&
        target.cardinality === 'one',
      'identity',
    )
  }
  if (target.cardinality === 'onePerUnit')
    assert(units && verify.coverage === 'eachUnit', 'onePerUnit')
  else if (identity) assert(verify.coverage === 'specifiedUnit', 'identity.coverage')
  else assert(!units && verify.coverage === 'target', 'target.coverage')
}

function validateSelection(fp: FingerprintV1, { css, attribute }: Validator) {
  const { mode, position, condition } = fp
  const { take, cardinality, layoutGroup, popup } = fp.target ?? {}
  if (take !== undefined)
    assert(
      Number.isInteger(take) &&
        take >= 1 &&
        take <= 32 &&
        fp.region &&
        !fp.identity &&
        !layoutGroup &&
        !popup &&
        (cardinality === 'many' || cardinality === 'onePerUnit') &&
        (!mode || mode === 'many') &&
        position === undefined &&
        !condition,
      'target.take',
    )
  if (fp.target?.layoutGroup)
    assert(fp.region && !fp.units && (!mode || mode === 'many'), 'layoutGroup.scope')
  if (fp.target?.popup)
    assert(
      fp.region &&
        !fp.region.heading &&
        !fp.units &&
        !fp.identity &&
        (!mode || mode === 'specific') &&
        fp.verify?.coverage === 'target',
      'popup.scope',
    )
  if (mode !== undefined)
    assert(['specific', 'position', 'many', 'condition'].includes(mode), 'mode')
  if (mode === 'position' || position !== undefined)
    assert(Number.isSafeInteger(position) && position! >= 1 && position! <= 1_000_000, 'position')
  if (mode === 'condition' || condition !== undefined) {
    assert(condition, 'condition')
    function field(rule: RowField, first = false) {
      const keys = ['css', 'attribute', 'op', 'value']
      shape(rule, first ? [...keys, 'and'] : keys)
      css(rule.css)
      text(rule.value, 256)
      if (rule.attribute !== undefined) attribute(rule.attribute)
      assert(['contains', 'equals', 'lt', 'gt', 'lte', 'gte'].includes(rule.op), 'condition.op')
      if (!['contains', 'equals'].includes(rule.op))
        assert(Number.isFinite(Number(rule.value)), 'condition.value')
    }
    field(condition, true)
    if (condition.and !== undefined) {
      list(condition.and, 3)
      for (const extra of condition.and) field(extra)
    }
  }
}

/** 切换到逐行、条件或位置方案后，不应再把最初点击的行键当作过滤条件。 */
function applySelection(fp: FingerprintV1) {
  if (!fp.mode) return
  if (fp.mode === 'specific') {
    fp.target.cardinality = 'one'
    return
  }
  if (fp.identity) {
    const { key } = fp.identity
    assert(typeof key === 'string' && /^[a-z_][\w:.-]{0,99}$/i.test(key), 'identity.key')
    const keyFilter = new RegExp('\\[' + key.replace(/[.:]/g, '\\$&') + '="[^"]+"\\]', 'g')
    fp.target.css = fp.target.css.map((selector) => selector.replace(keyFilter, '[' + key + ']'))
    delete fp.identity
  }
  fp.target.cardinality = fp.units ? 'onePerUnit' : 'many'
  fp.verify.coverage = fp.units ? 'eachUnit' : 'target'
}

export function compile(input: FingerprintV1): Plan {
  if (input?.schemaVersion !== 1 || input.enginePolicy !== 'dom-v1') {
    throw new MatcherError('UNSUPPORTED_VERSION', 'expected schema 1 and dom-v1')
  }
  const bundle = structuredClone(input)
  shape(bundle, [
    'schemaVersion',
    'enginePolicy',
    'intent',
    'mode',
    'position',
    'condition',
    'scope',
    'region',
    'units',
    'identity',
    'target',
    'verify',
  ])
  text(bundle.intent, 4096)

  const validator = createValidator()
  // 先检查原始字段，避免切换模式时隐去无效身份或错误覆盖配置。
  if (bundle.mode) {
    const initial = createValidator()
    validateScope(bundle, initial)
    validateTarget(bundle.target, initial)
    validateCoverage(bundle, initial)
  }
  validateSelection(bundle, validator)
  applySelection(bundle)
  validateScope(bundle, validator)
  validateTarget(bundle.target, validator)
  validateCoverage(bundle, validator)
  const { selectors, attributes } = validator
  for (const selector of selectors) collectSelectorAttributes(selector, attributes)
  return frozen({ bundle, selectors: [...selectors], attributes: [...attributes], sdkVersion })
}
