import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '../bridge'
import { saveCase } from '../cases/saveCase'
import { emptyListing } from '../contracts'
import { initialBoard, pickedEntry } from './board'
import { sample } from './publish'

vi.mock('../bridge', () => ({ invoke: vi.fn() }))
vi.mock('../cases/saveCase', () => ({ saveCase: vi.fn() }))
vi.mock('../shared/hooks', () => ({ useWire: vi.fn() }))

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
const persist = vi.mocked(saveCase)
beforeEach(() => {
  capture.mockReset().mockResolvedValue(page)
  persist.mockReset().mockResolvedValue(true)
})
describe('采集失败时单独保留现场', () => {
  it('没有找到目标时允许直接标记当前页面', async () => {
    expect(await sample('env', url, empty, undefined, '被折叠的按钮')).toBe(true)
    expect(capture).toHaveBeenCalledWith('capture.snapshot', {})
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({ name: '被折叠的按钮', fingerprint: undefined, snapshot: page }),
      true,
    )
  })
  it('追加目标未找到时，不把已有目标当作该失败样本的指纹', async () => {
    await sample('env', url, board, undefined, '追加分享按钮')
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({ name: '追加分享按钮', fingerprint: undefined }),
      true,
    )
  })
  it('无效指纹无法获取局部快照时，退回整页且移除失效配置', async () => {
    capture.mockRejectedValueOnce(Error('INVALID_SELECTOR'))
    await sample('env', url, board)
    expect(capture).toHaveBeenCalledTimes(2)
    expect(capture).toHaveBeenLastCalledWith('capture.snapshot', {})
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ fingerprint: undefined }), true)
  })
  it('用户取消标注时返回取消，换页时拒绝使用过期快照', async () => {
    persist.mockResolvedValueOnce(false)
    expect(await sample('env', url, board)).toBe(false)
    capture.mockResolvedValueOnce({ ...page, url: url + 'different' })
    await expect(sample('env', url, empty)).rejects.toThrow('已切换')
    expect(persist).toHaveBeenCalledTimes(1)
  })
})
