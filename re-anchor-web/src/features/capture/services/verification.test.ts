/**
 * 本文件职责：验证悬浮面板展开态证据核验、收起/重新展开状态转移以及批量提交前后的整组命中复核逻辑。
 * 在界面/业务链路中的位置：src/features/capture/services/ 的单元测试，覆盖 verification.ts 核心防漂移链路。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '../../../lib/bridge'
import { pickedEntry, toTarget } from '../model/board'
import { openedEvidence, verifiedSelectionSnapshots, verifyDraftPreview } from './verification'

vi.mock('../../../lib/bridge', () => ({ invoke: vi.fn() }))
vi.mock('../../../shared/hooks/useStudio', () => ({ useWire: vi.fn() }))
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
const entries = ['.one', '.two'].map((css) =>
  pickedEntry({
    intent: css,
    candidates: [],
    fingerprint: { target: { css: [css], cardinality: 'one' } },
  }),
)
const snapshot = { url, html: '<body/>', expected: ['1'] }
beforeEach(() => {
  call.mockReset()
})

describe('悬浮目标的高亮和已采集证据分别核验', () => {
  const popup = pickedEntry({
    evidenceId: 'popup',
    intent: '更多操作',
    candidates: [],
    fingerprint: {
      target: { css: ['.panel'], cardinality: 'one', popup: { triggerCss: '.trigger' } },
    },
  })
  const matched = { ...reports[0], targets: [{ token: 'same-node' }] }
  const closed = { ...matched, count: 0, decision: 'mismatch', reasonCode: 'POPUP_CLOSED' }
  const attested = (visible: boolean) => ({ snapshot, report: matched, visible })

  it('确认时只复核同一浮层证据，允许正常收起，但不接受旧文档的现场', async () => {
    const fingerprint = toTarget(popup).fingerprint
    call.mockResolvedValueOnce(attested(false)).mockResolvedValueOnce({
      ...attested(false),
      snapshot: { ...snapshot, url: url + 'another-page' },
    })
    await expect(openedEvidence(fingerprint, 'popup', url)).resolves.toMatchObject({
      visible: false,
    })
    await expect(openedEvidence(fingerprint, 'popup', url)).rejects.toThrow('点选')
    expect(call.mock.calls).toEqual([
      ['capture.attested', { fingerprint, evidenceId: 'popup' }],
      ['capture.attested', { fingerprint, evidenceId: 'popup' }],
    ])
  })

  it('收起后仍安装观察，保留展开时的匹配和保存证据', async () => {
    call.mockResolvedValueOnce(attested(false)).mockResolvedValueOnce(closed)
    const result = await verifyDraftPreview([popup], url)
    expect(result).toMatchObject({ check: { reports: [matched] }, popups: { 0: 'closed' } })
    expect(result?.problem).toBe('')
    expect(call.mock.calls).toEqual([
      ['capture.attested', { fingerprint: toTarget(popup).fingerprint, evidenceId: 'popup' }],
      ['matcher.preview', { fingerprint: toTarget(popup).fingerprint }],
    ])
  })

  it('读取证据时还展开，高亮前正常收起仍然可以保存', async () => {
    call.mockResolvedValueOnce(attested(true)).mockResolvedValueOnce(closed)
    expect(await verifyDraftPreview([popup], url)).toMatchObject({
      check: { reports: [matched] },
      popups: { 0: 'closed' },
      problem: '',
    })
  })

  it('读取证据后重新展开，确认高亮的是原范围才显示已高亮', async () => {
    call
      .mockResolvedValueOnce(attested(false))
      .mockResolvedValueOnce(matched)
      .mockResolvedValueOnce(attested(true))
    expect(await verifyDraftPreview([popup], url)).toMatchObject({
      check: { reports: [matched] },
      popups: { 0: 'open' },
      problem: '',
    })
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'capture.attested',
      'matcher.preview',
      'capture.attested',
    ])
  })

  it('同一网址的浮层核验只访问发起采集的标签，切换后不追加高亮', async () => {
    let active = true
    call.mockImplementationOnce(async () => {
      active = false
      return attested(true)
    })
    expect(await verifyDraftPreview([popup], url, () => active, 'tab-a')).toBeUndefined()
    expect(call.mock.calls).toEqual([
      [
        'capture.attested',
        { fingerprint: toTarget(popup).fingerprint, evidenceId: 'popup', tabId: 'tab-a' },
      ],
    ])
  })

  it('同数量但不同浮层对象使证据失效，并要求重新点选', async () => {
    call
      .mockResolvedValueOnce(attested(true))
      .mockResolvedValueOnce({ ...matched, targets: [{ token: 'different-node' }] })
      .mockResolvedValueOnce(attested(true))
    const result = await verifyDraftPreview([popup], url)
    expect(result).toMatchObject({
      popups: { 0: 'invalid' },
      problem: expect.stringContaining('点选'),
    })
    expect(result).not.toHaveProperty('check')
  })
})

describe('提交前后校验整组命中', () => {
  it('整组检查后逐个采集，最终再次检查整组', async () => {
    call.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : { results: reports },
    )
    expect(await verifiedSelectionSnapshots(entries, url)).toEqual([snapshot, snapshot])
    expect(call.mock.calls.map(([m]) => m)).toEqual([
      'matcher.block',
      'matcher.previewGroup',
      'capture.snapshot',
      'capture.snapshot',
      'matcher.previewGroup',
    ])
    expect(call.mock.calls[3][1]).toEqual({ fingerprint: toTarget(entries[1]).fingerprint })
  })
  it('同一网址的批量采集所有命令都携带独立标签 ID', async () => {
    call.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : { results: reports },
    )
    expect(await verifiedSelectionSnapshots(entries, url, undefined, 'tab-a')).toEqual([
      snapshot,
      snapshot,
    ])
    expect(call.mock.calls).toHaveLength(5)
    expect(
      call.mock.calls.every(([, payload]) => (payload as { tabId: string }).tabId === 'tab-a'),
    ).toBe(true)
  })
  it('最后一项同数错配导致整体失败', async () => {
    call
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ results: reports })
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ results: [reports[0], { ...reports[1], items: ['收藏'] }] })
    await expect(verifiedSelectionSnapshots(entries, url)).rejects.toThrow('变化')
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
      await expect(verifiedSelectionSnapshots(entries, url)).rejects.toThrow('不一致')
    }
  })
})
