/**
 * 本文件职责：验证采集目标单条直接保存与清单勾选批量保存的端到端提交流程，包括同数节点替换拦截、静态/浮层混合提交顺序与页面切换中断保护。
 * 在界面/业务链路中的位置：src/features/capture/services/ 的单元测试，覆盖 publish.ts 与 verification.ts 的集成边界。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, invoke } from '../../../lib/bridge'
import { emptyListing } from '../../../lib/contracts'
import { initialBoard, pickedEntry, toTarget } from '../model/board'
import { publishSelection, TargetVerificationError } from './publish'

vi.mock('../../../lib/bridge', () => ({
  api: vi.fn(),
  invoke: vi.fn(),
  fault: (error: Error) => error.message,
}))
vi.mock('../../../shared/hooks/useStudio', () => ({ useWire: vi.fn() }))

const url = 'https://site.example/'
const empty = initialBoard(emptyListing(), url, {})
const entry = pickedEntry({
  name: '点赞',
  intent: '点赞',
  candidates: [],
  fingerprint: { target: { css: ['.like'], cardinality: 'one' } },
})
const board = { ...empty, targets: [entry] }
const page = { url, html: '<body><div>点赞</div></body>', expected: [] }
const capture = vi.mocked(invoke)
const submit = vi.mocked(api)
beforeEach(() => {
  capture.mockReset().mockResolvedValue(page)
  submit.mockReset()
})

describe('仅保存清单所选目标', () => {
  const other = pickedEntry({
    name: '收藏',
    intent: '收藏',
    candidates: [],
    fingerprint: { target: { css: ['.favorite'], cardinality: 'one' } },
  })
  const confirmed = [entry, other]
  const selected = { ...board, targets: [confirmed[1]] }
  const batch = { ...board, targets: confirmed }
  const snapshot = { ...page, expected: ['1'] }
  const report = (token = 'node1') => ({
    count: 1,
    decision: 'matched',
    source: 'direct',
    sdkVersion: 'test',
    documentEpoch: 'doc',
    contextRevision: 2,
    items: ['相似按钮'],
    targets: [{ token }],
  })
  const popup = pickedEntry({
    evidenceId: 'popup-open',
    intent: '投稿面板',
    candidates: [],
    fingerprint: {
      target: {
        css: ['#popup'],
        cardinality: 'one',
        popup: { triggerCss: '#publish', relation: 'idref' },
      },
    },
  })

  it('直接保存时原高亮已换成同名同数的节点，要求重新确认', async () => {
    capture.mockResolvedValueOnce({}).mockResolvedValueOnce(report('new-node'))
    await expect(
      publishSelection('env', url, selected, () => true, {
        fingerprints: [toTarget(other).fingerprint],
        reports: [report('shown-node')],
      }),
    ).rejects.toMatchObject({ detail: expect.stringContaining('检查更新后的高亮') })
    expect(capture.mock.calls.map(([method]) => method)).toEqual([
      'matcher.block',
      'matcher.preview',
    ])
    expect(submit).not.toHaveBeenCalled()
  })

  it('只核对当前选中目标，并将它作为一次批量提交', async () => {
    capture.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : report(),
    )
    const saved = { targets: [{ name: '收藏' }] }
    submit.mockResolvedValue(saved)
    expect(await publishSelection('env', url, selected, () => true)).toEqual(saved)
    expect(capture.mock.calls.map(([method]) => method)).toEqual([
      'matcher.block',
      'matcher.preview',
      'capture.snapshot',
      'matcher.preview',
    ])
    expect(capture).not.toHaveBeenCalledWith(
      'matcher.preview',
      expect.objectContaining({
        fingerprint: expect.objectContaining({
          target: expect.objectContaining({ css: ['.like'] }),
        }),
      }),
    )
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      '/captures',
      'POST',
      expect.objectContaining({
        envId: 'env',
        targets: [expect.objectContaining({ name: '收藏', url, snapshot })],
      }),
    )
  })

  it('报告所选的失败项，跳过快照与批量提交', async () => {
    capture
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ results: [report(), { ...report(), decision: 'mismatch' }] })
    const failure = publishSelection('env', url, batch, () => true)
    await expect(failure).rejects.toBeInstanceOf(TargetVerificationError)
    await expect(failure).rejects.toMatchObject({
      index: 1,
      message: expect.stringContaining('收藏'),
      detail: expect.stringContaining('没有找到'),
    })
    expect(capture).toHaveBeenCalledTimes(2)
    expect(submit).not.toHaveBeenCalled()
  })

  it('同名且同数的元素在采集期间被替换时拒绝整组提交', async () => {
    capture
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ results: [report(), report('old')] })
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ results: [report(), report('replacement')] })
    await expect(publishSelection('env', url, batch, () => true)).rejects.toMatchObject({
      index: 1,
      message: expect.stringContaining('收藏'),
      detail: expect.stringContaining('页面内容已变化'),
    })
    expect(submit).not.toHaveBeenCalled()
  })

  it('混合保存时按清单顺序提交展开现场和实时快照', async () => {
    const closedPopup = { ...snapshot, html: '<body><div id="popup">投稿面板</div></body>' }
    capture
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(report())
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ report: report(), visible: false, snapshot: closedPopup })
      .mockResolvedValueOnce(report())
    await publishSelection('env', url, { ...board, targets: [popup, other] }, () => true)
    expect(capture.mock.calls).toEqual([
      ['matcher.block', { enabled: false }],
      ['matcher.preview', { fingerprint: toTarget(other).fingerprint }],
      ['capture.snapshot', { fingerprint: toTarget(other).fingerprint }],
      ['capture.attested', { fingerprint: toTarget(popup).fingerprint, evidenceId: 'popup-open' }],
      ['matcher.preview', { fingerprint: toTarget(other).fingerprint }],
    ])
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      '/captures',
      'POST',
      expect.objectContaining({
        targets: [
          expect.objectContaining({ name: '投稿面板', snapshot: closedPopup }),
          expect.objectContaining({ name: '收藏', snapshot }),
        ],
      }),
    )
  })

  it('一个浮层的证据失效时指出所选项并保留整批', async () => {
    const stale = {
      ...popup,
      name: '收藏面板',
      pick: { ...popup.pick, evidenceId: 'expired' },
    }
    capture
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ report: report(), visible: false, snapshot })
      .mockRejectedValueOnce(Error('面板已变化，请重新悬停展开。'))
    await expect(
      publishSelection('env', url, { ...board, targets: [popup, stale] }, () => true),
    ).rejects.toMatchObject({
      index: 1,
      message: expect.stringContaining('收藏面板'),
      detail: expect.stringContaining('重新悬停'),
    })
    expect(submit).not.toHaveBeenCalled()
  })

  it('拒绝不属于当前页面的展开证据', async () => {
    capture.mockResolvedValueOnce({}).mockResolvedValueOnce({
      report: report(),
      visible: false,
      snapshot: { ...snapshot, url: url + 'other' },
    })
    await expect(
      publishSelection('env', url, { ...board, targets: [popup] }, () => true),
    ).rejects.toMatchObject({ index: 0, detail: expect.stringContaining('重新悬停') })
    expect(submit).not.toHaveBeenCalled()
  })

  it('网址已切换时保留清单且不提交', async () => {
    capture.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : report(),
    )
    const isCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    await expect(publishSelection('env', url, selected, isCurrent)).rejects.toThrow('页面已切换')
    expect(submit).not.toHaveBeenCalled()
  })

  it('快照采集中的标签切换作废整个提交，不继续查询或保存', async () => {
    let active = true
    capture.mockImplementation(async (method) => {
      if (method !== 'capture.snapshot') return report()
      active = false
      return snapshot
    })
    await expect(
      publishSelection('env', url, selected, () => active, undefined, 'tab-a', 3),
    ).rejects.toThrow('页面已切换')
    expect(capture.mock.calls.map(([method]) => method)).toEqual([
      'matcher.block',
      'matcher.preview',
      'capture.snapshot',
    ])
    for (const [, payload] of capture.mock.calls)
      expect(payload).toMatchObject({ tabId: 'tab-a', activation: 3 })
    expect(submit).not.toHaveBeenCalled()
  })

  it('完整采集成功后将发起标签与激活代次交给宿主校验再提交', async () => {
    capture.mockImplementation(async (method) =>
      method === 'capture.snapshot' ? snapshot : report(),
    )
    await publishSelection('env', url, selected, () => true, undefined, 'tab-a', 3)
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      '/captures',
      'POST',
      expect.objectContaining({ envId: 'env' }),
      'tab-a',
      3,
    )
  })
})
