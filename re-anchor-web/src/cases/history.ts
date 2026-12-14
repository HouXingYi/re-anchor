import type { Sample, TestResult } from '../contracts'
import { api } from '../bridge'

import { compare } from './metrics'
import type { CaseSummary, CaseSource } from './execution'

export interface HistoryEntry {
  id: string
  title: string
  at: number | string
  results: TestResult[]
}

export interface SavedSuite {
  id: string
  createdAt?: string
  cases: Sample[]
  results: (TestResult & { caseId: string })[]
}

export async function listHistory(): Promise<HistoryEntry[]> {
  const suites = await api<SavedSuite[]>('/suites')
  return suites.map((suite) => ({
    id: suite.id,
    at: suite.createdAt || '',
    title: '历史批次',
    results: [],
  }))
}

export function restoreResults(suite: SavedSuite): TestResult[] {
  const byCase = new Map(suite.results.map((row) => [row.caseId, row]))
  return suite.cases.map((item) => {
    const row = byCase.get(item.caseId || item.id)
    const expected = item.expected || []
    const actual = row?.actual || null
    return {
      ...row,
      id: item.id || item.caseId!,
      name: item.name,
      expected,
      actual,
      passed: row?.passed ?? !!compare(expected, actual)?.exact,
      durationMs: row?.durationMs || 0,
      source: row?.source || row?.stage,
    }
  })
}

export async function loadHistory(item: HistoryEntry) {
  if (item.results.length) return item
  const suite = await api<SavedSuite>('/suites/' + item.id)
  return { ...item, results: restoreResults(suite) }
}

async function registerFixture(item: CaseSummary) {
  return api<Sample>('/cases', 'POST', {
    source: 'fixture',
    fixture: item.id,
    name: item.name,
    description: item.description,
    expected: item.expected,
    ...(item.id === 'deleted' ? { expectedDecision: 'mismatch' } : {}),
  })
}

interface SaveBatch {
  source: CaseSource
  batch: CaseSummary[]
  registered: Sample[]
  onRegistered: (item: Sample) => void
  version?: number
  results: TestResult[]
}

export async function saveHistory({
  source,
  batch,
  registered,
  onRegistered,
  version,
  results,
}: SaveBatch) {
  const ids: string[] = []
  for (const item of batch) {
    if (source === 'snapshot') {
      ids.push(item.id)
      continue
    }
    const existing = registered.find(
      (sample) => sample.source === 'fixture' && sample.fixture === item.id,
    )
    const record = existing || (await registerFixture(item))
    if (!existing) onRegistered(record)
    ids.push(record.id)
  }
  // The backend freezes the latest version by default. A single old snapshot needs an explicit version.
  const versions = version === undefined ? undefined : { [ids[0]]: version }
  const suite = await api<SavedSuite>('/suites', 'POST', { caseIds: ids, versions })
  for (const [index, result] of results.entries()) {
    const { actual, durationMs, reason, decision, raw } = result
    await api('/suites/' + suite.id + '/results', 'POST', {
      caseId: ids[index],
      actual,
      durationMs,
      stage: result.source || 'none',
      reason,
      decision,
      raw,
    })
  }
  return suite.id
}
