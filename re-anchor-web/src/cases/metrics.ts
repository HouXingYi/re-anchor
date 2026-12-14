import type { TestResult } from '../contracts'

// Match object identities as a multiset: duplicate hits count as extra objects.
export function compare(expected: string[], actual: string[] | null) {
  if (!actual) return null
  const missing = [...expected],
    extra: string[] = [],
    correct: string[] = []
  for (const key of actual) {
    const i = missing.indexOf(key)
    if (i < 0) extra.push(key)
    else correct.push(...missing.splice(i, 1))
  }
  return { correct, extra, missing, exact: extra.length === 0 && missing.length === 0 }
}

export function summarize(rows: TestResult[]) {
  const comparisons = rows.map((r) => compare(r.expected, r.actual))
  const applicable = comparisons.filter((r) => r !== null)
  return {
    accurate: applicable.filter((r) => r.exact).length,
    tested: applicable.length,
    extra: applicable.reduce((n, r) => n + r.extra.length, 0),
    missing: applicable.reduce((n, r) => n + r.missing.length, 0),
    passed: rows.filter((r, i) => r.passed !== false && comparisons[i]?.exact).length,
    duration: rows.reduce((n, r) => n + r.durationMs, 0),
  }
}
