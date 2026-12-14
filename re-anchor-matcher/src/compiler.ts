import type { Feature, FingerprintV1, Plan } from './types.js'

export const sdkVersion = '0.1.0'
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

function createValidator() {
  const attributes = new Set(defaultAttributes)
  const selectors = new Set<string>()
  function css(s: string) {
    text(s)
    selectors.add(s)
    for (const m of s.matchAll(/\[\s*([\w:-]+)/g)) attributes.add(m[1].toLowerCase())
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
    shape(region, ['css', 'cardinality'])
    css(region.css)
    assert(region.cardinality === 'one', 'region.cardinality')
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

function validateTarget(target: FingerprintV1['target'], { css, feature }: Validator) {
  shape(target, ['cardinality', 'css', 'must', 'exclude', 'signals'])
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

export function compile(input: FingerprintV1): Plan {
  if (input?.schemaVersion !== 1 || input.enginePolicy !== 'dom-v1') {
    throw new MatcherError('UNSUPPORTED_VERSION', 'expected schema 1 and dom-v1')
  }
  const bundle = structuredClone(input)
  shape(bundle, [
    'schemaVersion',
    'enginePolicy',
    'intent',
    'scope',
    'region',
    'units',
    'identity',
    'target',
    'verify',
  ])
  text(bundle.intent, 4096)

  const validator = createValidator()
  validateScope(bundle, validator)
  validateTarget(bundle.target, validator)
  validateCoverage(bundle, validator)
  const { selectors, attributes } = validator
  return frozen({ bundle, selectors: [...selectors], attributes: [...attributes], sdkVersion })
}
