/**
 * @fileoverview 指纹编译器（Fingerprint Compiler）。
 *
 * 本文件职责：
 * - 对输入的 `FingerprintV1` 进行深拷贝、版本号与字段白名单严格校验、特征复杂度限流、
 *   以及模式切换规整（`applySelection`）。
 * - 使用 `@csstools/css-tokenizer` 对所有 CSS 选择器执行静态词法扫描，提取属性观察依赖集合，
 *   使运行时观察器能够精准忽略无关 DOM 属性变更。
 * - 输出递归冻结（deep freeze）的不可变执行计划 `Plan`，确保运行期间规则不可被外部篡改。
 *
 * 在匹配引擎链路中的上下游位置：
 * - 上游：由 `src/index.ts` 对外暴露 `compile`、`sdkVersion` 与 `MatcherError`。
 * - 下游：产出的 `Plan` 被传入 `src/dom/dom.ts`（CSS 预校验与根链遍历）、`src/core/resolve.ts`
 *   （匹配评估）、`src/core/observe.ts`（属性变动过滤）与 `src/dom/row-cache.ts`（缓存资格判定）。
 */

import {
  isTokenIdent,
  isTokenOpenSquare,
  isTokenWhiteSpaceOrComment,
  tokenize,
} from '@csstools/css-tokenizer'
import type {
  Feature,
  FingerprintV1,
  Plan,
  RowField,
  RuleBundle,
  SelectorRuleV2,
} from '../types.js'

/** 当前 `@re-anchor/matcher` SDK 版本号，会写入每个编译产物与匹配结果中 */
export const sdkVersion = '0.3.0'

/**
 * 匹配引擎标准异常类型。
 *
 * 用于上报不可恢复的配置错误（如 `UNSUPPORTED_VERSION`、`INVALID_FINGERPRINT`）
 * 或浏览器原生 CSS 语法校验错误（`INVALID_SELECTOR`）。
 */
export class MatcherError extends Error {
  /**
   * @param code 机器可读的错误码
   * @param detail 具体出错字段或诊断详情
   */
  constructor(
    public readonly code: string,
    detail: string,
  ) {
    super(code + ': ' + detail)
    this.name = 'MatcherError'
  }
}

/**
 * 断言条件为真；失败时统一抛出 `INVALID_FINGERPRINT` 类型的 `MatcherError`。
 */
function assert(value: unknown, field: string): asserts value {
  if (!value) throw new MatcherError('INVALID_FINGERPRINT', field)
}

/**
 * 校验对象为非数组普通对象，且其所有自有键均在允许的白名单内。
 * 拒绝未知字段可防止拼写错误或注入可执行扩展字段被静默忽略。
 */
function shape(object: unknown, keys: string[]) {
  assert(object && typeof object === 'object' && !Array.isArray(object), keys.join(','))
  for (const key of Object.keys(object)) assert(keys.includes(key), 'unknown field ' + key)
}

/**
 * 校验非空字符串且长度不超过上限 `max`（默认 2048 字符）。
 */
function text(value: string, max = 2048) {
  assert(
    typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    'missing or invalid text',
  )
}

/**
 * 校验值为数组且元素个数不超过上限 `limit`（默认 32 项）。
 */
function list(value: unknown, limit = 32) {
  assert(Array.isArray(value) && value.length <= limit, 'invalid list')
}

/**
 * 对对象树执行深度递归冻结，保证编译产物 `Plan` 完全不可变。
 */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) frozen(child)
    Object.freeze(value)
  }
  return value
}

/**
 * 默认纳入观察依赖的基础 HTML/ARIA 属性列表。
 * 这些属性会直接影响元素可见性、可访问名称、语义角色或表单控件状态；
 * 指纹选择器与特征规则中额外引用的属性会在编译阶段动态追加到此集合。
 */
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

/**
 * 通过 CSS 词法分析提取选择器中所有属性选择器的本地属性名（转小写）。
 *
 * 仅在编译时收集观察器所需的属性依赖；CSS 语法合法性及实际匹配语义
 * 仍交由目标文档所在浏览器的原生选择器引擎在首次查询时判断。
 *
 * @param css 待分析的 CSS 选择器字符串
 * @param attributes 用于累加收集小写属性名的集合
 */
function collectSelectorAttributes(css: string, attributes: Set<string>) {
  // 快速跳过不含属性选择器的常见 CSS，避免无谓分词开销
  if (!css.includes('[')) return
  const tokens = tokenize({ css }).filter((token) => !isTokenWhiteSpaceOrComment(token))
  for (const [index, token] of tokens.entries()) {
    if (!isTokenOpenSquare(token)) continue
    // MutationRecord.attributeName 始终报告解码后的本地名称。
    // 需跳过 `[|attr]`、`[*|attr]`、`[ns|attr]` 中的命名空间前缀，
    // 同时正确区分连字符前缀运算符 `[lang|="en"]`（其 `|` 后面是 `=` 而非 ident）。
    let name = tokens[index + 1]
    if (name?.[1] === '|') name = tokens[index + 2]
    else if (tokens[index + 2]?.[1] === '|' && isTokenIdent(tokens[index + 3])) {
      name = tokens[index + 3]
    }
    // `name[4].value` 为 tokenizer 解码 CSS 转义序列（如 `\73 `、`\:`）后的真实属性名
    if (isTokenIdent(name)) attributes.add(name[4].value.toLowerCase())
  }
}

/**
 * 创建单次编译上下文校验器，统一收集并去重所有 CSS 选择器与观察属性依赖，
 * 同时跟踪特征树总节点数以防止异常复杂的规则配置。
 */
function createValidator() {
  const attributes = new Set(defaultAttributes)
  const selectors = new Set<string>()

  /** 校验非空 CSS 字符串并登记到待预检选择器集合 */
  function css(s: string) {
    text(s)
    selectors.add(s)
  }

  /** 校验合法属性名格式（上限 100 字符）并登记小写名称到观察属性集合 */
  function attribute(name: string) {
    text(name, 100)
    assert(/^[a-z_][\w:.-]*$/i.test(name), 'attribute name')
    attributes.add(name.toLowerCase())
  }

  /** 单份指纹内所有特征节点累计计数（上限 100） */
  let featureCount = 0

  /**
   * 递归校验单条特征规则及其逻辑子树。
   *
   * @param f 待校验的特征节点
   * @param weighted 是否为顶层加权软信号（允许携带 `weight` 字段）
   * @param depth 当前嵌套深度（严格限制 `< 5`，防止深层递归开销）
   */
  function feature(f: Feature, weighted = false, depth = 0) {
    // 限制总特征节点数 <= 100 且嵌套层级 < 5，控制单次候选求值最坏时间复杂度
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
        // 空逻辑组合没有明确业务语义，强制要求至少包含一个子条件
        assert(f.conditions.length, 'empty condition group')
        // 组合内部的子特征不允许单独带权重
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

function validateScopeRoots(scope: RuleBundle['scope'], { css }: Validator) {
  shape(scope, ['origin', 'pathPrefix', 'roots'])
  text(scope.origin)
  text(scope.pathPrefix)
  // 路径前缀必须以 `/` 开头，以便与 `location.pathname` 直接做前缀比对
  assert(scope.pathPrefix.startsWith('/'), 'pathPrefix')
  // 跨根跳点上限 16 层，防止过深嵌套的 Shadow/iframe 链路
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
}

/**
 * 校验指纹的页面作用域（`scope`）、业务区域（`region`）与行单元（`units`）定义。
 */
function validateScope({ scope, region, units }: FingerprintV1, validator: Validator) {
  const { css, attribute, feature } = validator
  validateScopeRoots(scope, validator)
  if (region !== undefined) {
    shape(region, ['css', 'cardinality', 'heading'])
    css(region.css)
    // 当前版本仅支持确定唯一的单业务区域
    assert(region.cardinality === 'one', 'region.cardinality')
    if (region.heading !== undefined) {
      shape(region.heading, ['css', 'equals'])
      css(region.heading.css)
      // 区域标题限定 80 字符以内，防止将大段正文误当标题用于消歧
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

/**
 * 校验目标定义（`target`）：含悬浮锚点、网格布局组、CSS 选择器、硬/排除特征与加权软信号。
 */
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
      // `idref` 关系禁止冗余携带 `containerCss`，并把引用属性加入观察器依赖
      assert(popup.relation === 'idref' && !('containerCss' in popup), 'popup.relation')
      for (const name of ['aria-controls', 'aria-owns', 'popovertarget']) attribute(name)
    }
    // 面板动态切换为模态框或插入敏感输入（密码/验证码/卡号）时需及时触发重检
    attribute('aria-modal')
    attribute('autocomplete')
    // 悬浮面板仅支持单目标模式，且不可与网格布局组混用
    assert(target.cardinality === 'one' && !target.layoutGroup, 'popup.cardinality')
  }
  if (target.layoutGroup !== undefined) {
    const group = target.layoutGroup
    shape(group, ['anchorCss', 'side', 'rows', 'columns', 'row', 'column', 'cells'])
    css(group.anchorCss)
    // 网格布局组天然对应多张卡片集合，要求 cardinality 为 `many`
    assert(target.cardinality === 'many', 'layoutGroup.cardinality')
    assert(group.side === 'left' || group.side === 'right', 'layoutGroup.side')
    // 几何网格限定为 2×2 至 6×6，避免退化为单行/单列或过密误拼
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
      // 指定精确卡位列表 `cells` 时，不允许再同时指定按行/按列筛选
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
        // 按行优先线性下标去重，防止重复声明同一个卡位坐标
        const index = (row - 1) * group.columns + column - 1
        assert(!seen.has(index), 'layoutGroup.duplicateCell')
        seen.add(index)
      }
    }
  }
  assert(['one', 'many', 'onePerUnit'].includes(target.cardinality), 'target.cardinality')
  // 直接 CSS 选择器限定 1~12 条
  list(target.css, 12)
  assert(target.css.length, 'target.css')
  target.css.forEach(css)
  list(target.must)
  list(target.exclude)
  list(target.signals)
  for (const f of [...target.must, ...target.exclude]) feature(f)
  for (const signal of target.signals) {
    feature(signal, true)
    // 权重必须为有限正数且不超过 1000，避免 Infinity/NaN 或数值溢出破坏归一化打分
    assert(
      Number.isFinite(signal.weight) && signal.weight > 0 && signal.weight <= 1000,
      'signal.weight',
    )
  }
}

/**
 * 校验就绪策略（`verify`）、对象身份（`identity`）与覆盖模式（`coverage`）之间的一致性。
 */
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
    // 指定身份仅适用于单目标，且其键属性名必须与行单元声明的 `units.unitKey` 一致
    assert(
      identity.kind === 'unitKeyEquals' &&
        identity.key === units?.unitKey &&
        target.cardinality === 'one',
      'identity',
    )
  }
  // 强制三种基数/身份形态与 `verify.coverage` 严格一一对应，防止覆盖语义含糊：
  // 1) onePerUnit → 必须声明 units 且 coverage='eachUnit'
  // 2) 指定 identity → 必须 coverage='specifiedUnit'
  // 3) 其余普通单/多目标 → 不能残留 units 且必须 coverage='target'
  if (target.cardinality === 'onePerUnit')
    assert(units && verify.coverage === 'eachUnit', 'onePerUnit')
  else if (identity) assert(verify.coverage === 'specifiedUnit', 'identity.coverage')
  else assert(!units && verify.coverage === 'target', 'target.coverage')
}

/**
 * 校验高层选择模式（`mode`）、`position`、`condition`、`take` 以及 `layoutGroup`/`popup`
 * 与整体作用域之间的互斥与依赖约束。
 */
function validateSelection(fp: FingerprintV1, { css, attribute }: Validator) {
  const { mode, position, condition } = fp
  const { take, cardinality, layoutGroup, popup } = fp.target ?? {}
  if (take !== undefined)
    // `take`（取前 N 项）必须在明确区域内执行，限定 1~32 项，且只能用于集合型规则（many/onePerUnit），
    // 不得与指定身份、网格布局、悬浮面板、单位置或条件筛选叠加，避免语义冲突。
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
    // 布局组依赖区域容器的直接子元素几何排布，不与行单元混用，且仅兼容 `many` 模式
    assert(fp.region && !fp.units && (!mode || mode === 'many'), 'layoutGroup.scope')
  if (fp.target?.popup)
    // 悬浮面板以 `region.css` 指向面板自身，不支持标题消歧/行单元/身份，且仅限单目标模式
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
    // 1 基文档位置上限一百万，拒绝 0、负数或非安全整数
    assert(Number.isSafeInteger(position) && position! >= 1 && position! <= 1_000_000, 'position')
  if (mode === 'condition' || condition !== undefined) {
    assert(condition, 'condition')
    /** 校验单条行条件字段（仅顶层允许携带 `and`，禁止嵌套多层 `and`） */
    function field(rule: RowField, first = false) {
      const keys = ['css', 'attribute', 'op', 'value']
      shape(rule, first ? [...keys, 'and'] : keys)
      css(rule.css)
      text(rule.value, 256)
      if (rule.attribute !== undefined) attribute(rule.attribute)
      assert(['contains', 'equals', 'lt', 'gt', 'lte', 'gte'].includes(rule.op), 'condition.op')
      // 数值类运算符的目标值必须在编译期即可解析为有限数字
      if (!['contains', 'equals'].includes(rule.op))
        assert(Number.isFinite(Number(rule.value)), 'condition.value')
    }
    field(condition, true)
    if (condition.and !== undefined) {
      // 最多额外附加 3 条同行交集条件（合计最多 4 条）
      list(condition.and, 3)
      for (const extra of condition.and) field(extra)
    }
  }
}

/**
 * 按高层 `mode` 规整指纹的 `cardinality`、`coverage` 与行键过滤。
 *
 * 切换到逐行（`many`）、条件（`condition`）或位置（`position`）方案后，
 * 不应再把最初点击录制时写入的具体行键值当作过滤条件，需要把 `[key="value"]` 宽化为 `[key]`
 * 并移除 `identity`。
 */
function applySelection(fp: FingerprintV1) {
  if (!fp.mode) return
  if (fp.mode === 'specific') {
    fp.target.cardinality = 'one'
    return
  }
  if (fp.identity) {
    const { key } = fp.identity
    assert(typeof key === 'string' && /^[a-z_][\w:.-]{0,99}$/i.test(key), 'identity.key')
    // 将形如 `[data-key="01"]` 的特定行属性约束泛化为存在性约束 `[data-key]`
    const keyFilter = new RegExp('\\[' + key.replace(/[.:]/g, '\\$&') + '="[^"]+"\\]', 'g')
    fp.target.css = fp.target.css.map((selector) => selector.replace(keyFilter, '[' + key + ']'))
    delete fp.identity
  }
  fp.target.cardinality = fp.units ? 'onePerUnit' : 'many'
  fp.verify.coverage = fp.units ? 'eachUnit' : 'target'
}

/**
 * 编译并校验 `FingerprintV1`，产出可复用、深度冻结的不可变执行计划 `Plan`。
 *
 * 编译流程：
 * 1. 校验协议版本（`schemaVersion: 1`）与引擎策略（`enginePolicy: 'dom-v1'`）；
 * 2. 深拷贝输入并执行顶层白名单校验；
 * 3. 若声明了 `mode`，先对规整前的原始配置做完整校验，防止规整步骤掩盖非法原始字段；
 * 4. 校验选择模式、执行 `applySelection` 规整并复检最终配置；
 * 5. 从全部去重 CSS 选择器中静态提取观察器属性依赖，递归冻结返回。
 *
 * @param input 原始指纹配置对象（不会被修改）
 * @returns 不可变的编译执行计划
 * @throws {MatcherError} 当版本不支持、存在未知字段或规则约束不合法时抛出
 */
/** 编译并校验 v2 版 CSS-First 规则（`css-v1`）。 */
function compileCssV1(input: SelectorRuleV2): Plan {
  const bundle = structuredClone(input)
  shape(bundle, [
    'schemaVersion',
    'enginePolicy',
    'intent',
    'scope',
    'selector',
    'fallbackSelectors',
    'textFilter',
  ])
  text(bundle.intent, 4096)
  const validator = createValidator()
  validateScopeRoots(bundle.scope, validator)
  validator.css(bundle.selector)
  if (bundle.fallbackSelectors !== undefined) {
    list(bundle.fallbackSelectors, 12)
    for (const sel of bundle.fallbackSelectors) validator.css(sel)
  }
  if (bundle.textFilter !== undefined) {
    shape(bundle.textFilter, ['op', 'value'])
    assert(['contains', 'equals', 'notContains'].includes(bundle.textFilter.op), 'textFilter.op')
    text(bundle.textFilter.value, 256)
  }
  const { selectors, attributes } = validator
  for (const selector of selectors) collectSelectorAttributes(selector, attributes)
  return frozen({ bundle, selectors: [...selectors], attributes: [...attributes], sdkVersion })
}

export function compile(input: RuleBundle): Plan {
  if (input?.schemaVersion === 2 && input.enginePolicy === 'css-v1') {
    return compileCssV1(input)
  }
  if (input?.schemaVersion !== 1 || input.enginePolicy !== 'dom-v1') {
    throw new MatcherError('UNSUPPORTED_VERSION', 'expected schema 1/dom-v1 or schema 2/css-v1')
  }
  // 深拷贝隔离外部引用，避免后续调用方修改原对象污染运行中计划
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
  // 先检查原始字段，避免切换模式（如删去 identity）时隐去无效身份或错误覆盖配置。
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
