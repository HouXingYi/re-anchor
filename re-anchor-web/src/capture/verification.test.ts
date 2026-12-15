import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '../bridge'
import { verifiedSnapshots } from './verification'

vi.mock('../bridge', () => ({ invoke: vi.fn() }))
vi.mock('../shared/hooks', () => ({ useWire: vi.fn() }))
const call = vi.mocked(invoke)
const url = 'https://site.example/'
const reports = ['点赞', '投币'].map((text) => ({
  items: [text],
  source: 'direct',
  count: 1,
  decision: 'matched',
  documentEpoch: 'doc',
  contextRevision: 2,
  sdkVersion: 'test',
}))
const check = { reports, fingerprints: [{ id: 'one' }, { id: 'two' }] }
const snapshot = { url, html: '<body/>', expected: ['1'] }
beforeEach(() => {
  call.mockReset()
})

describe('提交前后校验整组命中', () => {
  it('整组检查后逐个采集，最终再次检查整组', async () => {
    call.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : { results: reports },
    )
    expect(await verifiedSnapshots(check, url)).toEqual([snapshot, snapshot])
    expect(call.mock.calls.map(([m]) => m)).toEqual([
      'matcher.block',
      'matcher.previewGroup',
      'capture.snapshot',
      'capture.snapshot',
      'matcher.previewGroup',
    ])
    expect(call.mock.calls[3][1]).toEqual({ fingerprint: check.fingerprints[1] })
  })
  it('最后一项同数错配导致整体失败', async () => {
    call
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ results: reports })
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ results: [reports[0], { ...reports[1], items: ['收藏'] }] })
    await expect(verifiedSnapshots(check, url)).rejects.toThrow('变化')
  })
  it('手动留样只取当前目标快照，仍然整组核对页面', async () => {
    call.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : { results: reports },
    )
    expect(await verifiedSnapshots(check, url, 1)).toEqual([snapshot])
    expect(call.mock.calls[2]).toEqual(['capture.snapshot', { fingerprint: check.fingerprints[1] }])
    expect(call.mock.calls.filter(([method]) => method === 'matcher.previewGroup')).toHaveLength(2)
  })
  it('任一快照网址不一致或预期为空时停止提交', async () => {
    for (const bad of [
      { ...snapshot, url: url + 'new' },
      { ...snapshot, expected: [] },
    ]) {
      call
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ results: reports })
        .mockResolvedValueOnce(bad)
      await expect(verifiedSnapshots(check, url)).rejects.toThrow('不一致')
    }
  })
})
