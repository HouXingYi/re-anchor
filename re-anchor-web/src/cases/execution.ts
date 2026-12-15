import type { TestResult, Fixture, SavedCase, ReportEntry } from '../contracts'
import { invoke, fault } from '../bridge'
import { compare } from './metrics'

export type Entry = SavedCase | (Fixture & { source: 'fixture' })
export async function runCase(item: Entry, useAI = false): Promise<TestResult> {
  const { id, name, source } = item
  if (useAI && source !== 'healing') throw Error('仅自愈样本支持 AI 测试。')
  try {
    const response = await invoke<TestResult>(useAI ? 'testing.ai' : 'testing.run', { id, source })
    const expected = item.source === 'fixture' ? item.expected : response.expected
    const same = compare(expected, response.actual)
    return { ...response, name, id, expected, passed: !!response.passed && !!same?.exact }
  } catch (error) {
    return {
      id,
      name,
      passed: false,
      reason: fault(error),
      expected: item.source === 'fixture' ? item.expected : [],
      actual: null,
      durationMs: 0,
    }
  }
}

export function changes(old: ReportEntry, next: ReportEntry) {
  const prior = new Map(old.results.map((item) => [item.id, item]))
  const shared = next.results.filter(
    (item) =>
      item.actual &&
      prior.get(item.id)?.actual &&
      compare(item.expected, prior.get(item.id)!.expected)?.exact,
  )
  return {
    compared: shared.length,
    regressions: shared.filter((item) => prior.get(item.id)?.passed && !item.passed),
    improved: shared.filter((item) => !prior.get(item.id)?.passed && item.passed),
  }
}
export function timings(results: TestResult[]) {
  const ms = results
    .filter((r) => r.actual)
    .map((r) => r.durationMs)
    .sort((a, b) => a - b)
  if (!ms.length) return { p95: '—', mean: '—' }
  return {
    p95: ms[Math.ceil(ms.length * 0.95) - 1].toFixed(1),
    mean: (ms.reduce((sum, x) => sum + x, 0) / ms.length).toFixed(1),
  }
}
