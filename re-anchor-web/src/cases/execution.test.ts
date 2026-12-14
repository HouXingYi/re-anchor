import { describe, expect, it, vi, afterEach } from 'vitest'

import { api, invoke } from '../bridge'
import type { Sample, TestResult } from '../contracts'
import { fingerprint } from '../tests/samples'

import { runCase, casePassed } from './execution'
import { saveHistory, restoreResults } from './history'

vi.mock('../bridge', () => ({
  api: vi.fn(),
  invoke: vi.fn(),
  fault: (error: Error) => error.message,
}))
afterEach(() => vi.resetAllMocks())
const first: Sample = {
  id: 'case1',
  version: 1,
  name: '商店',
  source: 'snapshot',
  fingerprint,
  snapshot: { tag: 'div', attrs: {}, children: [] },
  expected: ['old'],
}
const second: Sample = {
  ...first,
  version: 2,
  expected: ['new'],
  snapshot: { tag: 'article', attrs: {}, children: [] },
  fingerprint: { ...fingerprint, intent: '新版目标' },
}
const result: TestResult = {
  id: 'case1',
  expected: ['new'],
  actual: ['new'],
  durationMs: 2,
  decision: 'matched',
}

describe('运行和存储现场用例', () => {
  it('最新现场与首版指纹组合，不向匹配器发送预期', async () => {
    vi.mocked(api).mockResolvedValueOnce({ ...second, versions: [first, second] })
    vi.mocked(invoke).mockResolvedValueOnce({ ...result, expected: ['wrong'] })
    const row = await runCase(second, 'snapshot')
    expect(invoke).toHaveBeenCalledWith('testing.run', {
      snapshot: { tree: second.snapshot, truncated: false },
      fingerprint: first.fingerprint,
    })
    expect(row).toMatchObject({ name: '商店 · V2', expected: ['new'], passed: true })
  })
  it('环境错误计为未执行，不等同于空集合', async () => {
    vi.mocked(api).mockRejectedValueOnce(Error('样本不可读'))
    const row = await runCase(first, 'snapshot')
    expect(row).toMatchObject({ actual: null, passed: false, reason: '样本不可读' })
    expect(invoke).not.toHaveBeenCalled()
  })
  it('独立判定同时检查对象身份与预期断言', () => {
    expect(casePassed('fixture', ['new'], { ...result, passed: false })).toBe(false)
    expect(casePassed('fixture', ['old'], { ...result, passed: true })).toBe(false)
    expect(casePassed('snapshot', ['new'], { ...result, decision: 'uncertain' })).toBe(false)
  })
  it('指定旧版本时冻结所选版本并按业务键找回结果', async () => {
    vi.mocked(api).mockResolvedValueOnce({ id: 'suite' })
    await saveHistory({
      batch: [first],
      results: [result],
      source: 'snapshot',
      version: 1,
      registered: [],
      onRegistered: vi.fn(),
    })
    expect(api).toHaveBeenNthCalledWith(1, '/suites', 'POST', {
      caseIds: ['case1'],
      versions: { case1: 1 },
    })
    const rows = restoreResults({
      id: 'suite',
      cases: [{ ...first, id: 'absent' }, second],
      results: [{ ...result, caseId: 'case1' }],
    })
    expect(rows[0].actual).toBeNull()
    expect(rows[0].passed).toBe(false)
    expect(rows[1].actual).toEqual(['new'])
    expect(rows[1].passed).toBe(true)
  })
})
