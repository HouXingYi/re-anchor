import { afterEach, describe, it, expect, vi } from 'vitest'
import { invoke } from '../bridge'
import { changes, runCase, timings } from './execution'
vi.mock('../bridge', () => ({ invoke: vi.fn(), fault: (e: Error) => e.message }))
afterEach(() => vi.resetAllMocks())
const sample = { id: 'one', name: '按钮', source: 'healing' as const }
const successful = { id: 'one', actual: ['a'], expected: ['a'], passed: true, durationMs: 2 }
describe('本地测试', () => {
  it('自愈用例默认只做本地验证，后端保存的答案不经 AI', async () => {
    vi.mocked(invoke).mockResolvedValue(successful)
    expect((await runCase(sample)).passed).toBe(true)
    expect(invoke).toHaveBeenCalledWith('testing.run', { id: 'one', source: 'healing' })
  })
  it('AI 只能单独用于自愈样本', async () => {
    await expect(runCase({ ...sample, source: 'snapshot' }, true)).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
    vi.mocked(invoke).mockResolvedValue(successful)
    await runCase(sample, true)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke).toHaveBeenCalledWith('testing.ai', { id: 'one', source: 'healing' })
  })
  it('预期与实际数量相同但对象不符时仍未通过', async () => {
    vi.mocked(invoke).mockResolvedValue({ ...successful, actual: ['b'] })
    expect((await runCase(sample)).passed).toBe(false)
  })
  it('区分未执行与未命中', async () => {
    vi.mocked(invoke).mockRejectedValue(Error('页面关闭'))
    expect((await runCase(sample)).actual).toBeNull()
  })
  it('只比较相同用例和相同答案的成功变化', () => {
    const entry = { id: 'r1', sdkVersion: 'v1', createdAt: '', results: [successful] }
    const failed = { ...successful, passed: false, actual: [] }
    expect(changes(entry, { ...entry, results: [failed] }).regressions).toEqual([failed])
    expect(changes(entry, { ...entry, results: [{ ...failed, expected: ['b'] }] }).compared).toBe(0)
    expect(changes({ ...entry, results: [failed] }, entry).improved).toEqual([successful])
  })
  it('未执行不计入延时', () => {
    expect(
      timings([
        successful,
        { ...successful, durationMs: 6 },
        { ...successful, actual: null, durationMs: 100 },
      ]),
    ).toEqual({ p95: '6.0', mean: '4.0' })
  })
})
