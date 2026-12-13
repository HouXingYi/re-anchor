import type { Signal } from './types.js'

export type Rank<T> = {
  item: T
  score: number
  independent: number
  featureScores: number[]
  direct: boolean
}
export function rank<T>(item: T, direct: boolean, signals: Signal[], matches: (signal: Signal) => boolean): Rank<T> {
  let total = 0, earned = 0
  const groups = new Set<string>()
  const featureScores = signals.map(signal => {
    total += signal.weight
    if (!matches(signal)) return 0
    earned += signal.weight
    const key = signal.kind === 'name' || signal.kind === 'text' ? 'label'
      : signal.kind === 'attribute' ? 'attribute:' + signal.name : signal.kind
    groups.add(key)
    return 1
  })
  return { item, score: total ? earned / total : Number(direct), direct, independent: groups.size, featureScores }
}

export function decide<T>(candidates: Rank<T>[], step: boolean, hasSignals: boolean): {
  reasonCode?: string; score?: number; featureScores?: number[]; runnerUpGap?: number; winner?: Rank<T>
} {
  const min = step ? 0.92 : 0.85
  const lead = step ? 0.2 : 0.15
  let best: Rank<T> | undefined, second: Rank<T> | undefined
  for (const next of candidates) {
    if (!best || next.score > best.score) { second = best; best = next }
    else if (!second || second.score < next.score) second = next
  }
  if (!best) return { reasonCode: 'TARGET_MISSING' }
  const gap = best.score - (second?.score ?? 0)
  const diagnostics = { score: best.score, featureScores: best.featureScores, runnerUpGap: gap }
  if (best.score < min || (hasSignals && best.independent < 2)) {
    return { ...diagnostics, reasonCode: 'INSUFFICIENT_EVIDENCE' }
  }
  if (second && gap + Number.EPSILON < lead) return { ...diagnostics, reasonCode: 'AMBIGUOUS' }
  return { ...diagnostics, winner: best }
}
