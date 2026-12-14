import type { Sample, TestResult } from '../contracts'
import { api, fault, invoke } from '../bridge'

import { compare } from './metrics'

export type CaseSource = 'fixture' | 'snapshot'
export interface CaseSummary {
  id: string
  name: string
  description?: string
  expected: string[]
  version?: number
}

export function snapshotInput(record: Sample, selected?: Sample) {
  const baseline = record.versions?.find((version) => version.version === 1) || record
  const page = selected || record
  if (!baseline.fingerprint) throw Error('缺少基准指纹或指定的现场版本')
  if (!page.snapshot) throw Error('本机快照已失效，请重新保存现场')
  const snapshot =
    'tree' in page.snapshot ? page.snapshot : { tree: page.snapshot, truncated: false }
  // Only the first fingerprint and the chosen page go to the matcher. Keep expected answers separate.
  return { snapshot, fingerprint: baseline.fingerprint }
}

export function casePassed(source: CaseSource, expected: string[], response: TestResult) {
  const identities = compare(expected, response.actual)
  const accepted =
    source === 'fixture' ? response.passed : ['matched', 'empty'].includes(response.decision || '')
  return !!identities?.exact && !!accepted
}

export async function runCase(
  item: CaseSummary,
  source: CaseSource,
  selected?: Sample,
): Promise<TestResult> {
  const { id } = item
  let { name, expected } = item
  try {
    let observed: TestResult
    if (source === 'fixture') {
      const responses = await invoke<TestResult[]>('testing.run', { caseIds: [id] })
      observed = responses[0]
    } else {
      const record = await api<Sample>('/cases/' + id)
      const page = selected || record
      expected = page.expected
      name += ' · V' + page.version
      observed = await invoke<TestResult>('testing.run', snapshotInput(record, page))
    }
    return { ...observed, id, name, expected, passed: casePassed(source, expected, observed) }
  } catch (error) {
    return { id, name, expected, durationMs: 0, actual: null, passed: false, reason: fault(error) }
  }
}
