import type { Scope, Candidate, PickedTarget, Evidence } from '../contracts'
import { maskText } from '../privacy'

/** The agent only receives masked text and feature categories. DOM, URL and CSS stay in the renderer. */
export function describeTarget(
  pick: PickedTarget,
  text: string,
  scope: Scope | undefined,
  feedback: string,
) {
  return {
    intent: maskText(text),
    hasPeers: pick.candidates.some((c) => c.fingerprint.target.cardinality === 'onePerUnit'),
    ...(scope && { scope }),
    ...(feedback.trim() && { feedback: maskText(feedback) }),
  }
}

export function describeCandidates(
  pool: Candidate[],
  intent: string,
  scope: Scope,
  feedback: string,
  report?: Evidence,
) {
  const features = pool.map(({ fingerprint }, index) => {
    const traits = fingerprint.target.signals?.map((signal) => signal.kind).join('、') || '无'
    return `c${index} · 身份条件${fingerprint.identity ? '有' : '无'} · 线索类型 ${traits} · 排除条件 ${fingerprint.target.exclude?.length || 0}`
  })
  if (report)
    features.push(
      `上轮结果 ${report.decision} · 命中 ${report.count} · 漏选 ${report.missingUnits?.length || 0}`,
    )
  return {
    intent: maskText(intent),
    scope,
    features,
    ...(feedback && { feedback: maskText(feedback) }),
    candidates: pool.map((candidate, index) => ({
      ref: 'c' + index,
      name: maskText(candidate.name),
      cardinality: candidate.fingerprint.target.cardinality,
    })),
  }
}

export function textForScope(pick: PickedTarget, text: string, scope: Scope) {
  const isGenerated = pick.candidates.some((candidate) => candidate.fingerprint.intent === text)
  if (!isGenerated) return text
  const alternative = pick.candidates.find(
    (candidate) => candidate.fingerprint.target.cardinality === scope,
  )
  return alternative?.fingerprint.intent || text
}

export function availableScopes(pick: PickedTarget) {
  return [
    ...new Set([
      pick.fingerprint.target.cardinality,
      ...pick.candidates.map((candidate) => candidate.fingerprint.target.cardinality),
    ]),
  ]
}
