import type { AIResult, Candidate, Fingerprint, PickedTarget, Scope } from '../contracts'

const maxCandidates = 12

function attributeAlternative(source: Candidate, known: Candidate[]): Candidate | undefined {
  const fp = source.fingerprint
  const attr = fp.target.signals?.find(
    (signal) => signal.kind === 'attribute' && signal.name && typeof signal.equals === 'string',
  )
  if (!attr?.name || !attr.equals || !/^[\w-]+$/.test(attr.name) || !/^[\w-]+$/.test(attr.equals))
    return
  const selector = '[' + attr.name + '="' + attr.equals + '"]'
  const alreadyOffered = known.some(
    (item) =>
      item.fingerprint.target.cardinality === fp.target.cardinality &&
      (item.name.includes('稳定操作属性') || item.fingerprint.target.css.includes(selector)),
  )
  if (alreadyOffered) return
  return {
    name: '稳定操作属性',
    explanation: '沿用范围与身份条件，依赖业务属性保持不变。',
    fingerprint: { ...fp, target: { ...fp.target, css: [selector] } },
  }
}

export function localCandidates(pick: PickedTarget, manual?: Fingerprint) {
  const supplied = pick.candidates.length
    ? pick.candidates.slice()
    : [{ name: '元素特征', fingerprint: pick.fingerprint }]
  if (manual) supplied.push({ name: '用户调整的局部 CSS', fingerprint: manual })
  const options: Candidate[] = []
  function add(candidate?: Candidate) {
    if (!candidate || options.length >= maxCandidates) return
    const target = candidate.fingerprint.target
    const duplicate = options.some(
      (other) =>
        other.fingerprint.target.cardinality === target.cardinality &&
        (other.name === candidate.name ||
          other.fingerprint.target.css.join(',') === target.css.join(',')),
    )
    if (!duplicate) options.push(candidate)
  }
  supplied.forEach(add)
  // Preserve the extension's order and stable local refs before adding fallback strategies.
  for (const candidate of supplied) add(attributeAlternative(candidate, options))
  return options
}

export function candidatePlan(
  pool: Candidate[],
  scope: Scope,
  intent: string,
  ai?: AIResult,
): Candidate[] {
  const byRef = new Map(pool.map((candidate, index) => ['c' + index, candidate]))
  const ordered = new Map<string, Candidate>()
  function add(ref: string, explanation?: string) {
    const item = byRef.get(ref)
    if (!item || item.fingerprint.target.cardinality !== scope || ordered.has(ref)) return
    ordered.set(ref, {
      ...item,
      explanation: explanation || item.explanation,
      fingerprint: { ...item.fingerprint, intent: intent.trim() },
    })
  }
  // A model may rank known local references, never supply executable CSS.
  for (const recommendation of ai?.candidates || []) {
    if (!recommendation.cardinality || recommendation.cardinality === scope)
      add(recommendation.ref, recommendation.explanation)
  }
  if (!ordered.size) pool.forEach((_, i) => add('c' + i))
  return [...ordered.values()]
}
