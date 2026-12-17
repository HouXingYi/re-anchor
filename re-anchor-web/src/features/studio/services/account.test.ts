/**
 * 本文件职责：验证账号登录昵称规范化、Unicode 码点边界校验以及并发账号恢复去重逻辑。
 * 在界面/业务链路中的位置：src/features/studio/services/ 的单元测试，确保账号门禁输入与恢复状态机稳定。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '../../../lib/bridge'
import { currentAccount, login } from './account'

vi.mock('../../../lib/bridge', () => ({ invoke: vi.fn() }))
const call = vi.mocked(invoke)
beforeEach(() => {
  call.mockReset()
})

describe('昵称登录', () => {
  it('只发标准化昵称，使用服务端的原账号名称', async () => {
    const original = { id: 'one', name: 'Alex' }
    call.mockResolvedValueOnce(original)
    expect(await login('　ａｌｅｘ ')).toEqual(original)
    expect(call.mock.calls).toEqual([['account.login', { name: 'alex' }]])
  })
  it('按 Unicode 码点计数，阻止空白、隐藏字符和过长的昵称', async () => {
    const name = '🚀'.repeat(32)
    for (const bad of ['   ', '　\u200b', 'A\u0000B', 'A\u2028B', 'A\uD800B', name + '尾']) {
      await expect(login(bad)).rejects.toThrow('昵称')
    }
    expect(call).not.toHaveBeenCalled()
    call.mockResolvedValueOnce({ id: 'valid', name })
    expect(await login(name)).toEqual({ id: 'valid', name })
  })
  it('并发恢复只查询一次，失效或退出后重新读取当前账号', async () => {
    call.mockResolvedValueOnce({ id: 'one', name: '小安' }).mockResolvedValueOnce(null)
    const first = currentAccount()
    expect(currentAccount()).toBe(first)
    expect(await first).toEqual({ id: 'one', name: '小安' })
    expect(await currentAccount()).toBeNull()
    expect(call.mock.calls).toEqual([['account.current'], ['account.current']])
  })
  it('恢复失败允许重试，未登录不创建环境或调用业务接口', async () => {
    call.mockRejectedValueOnce(Error('连接失败')).mockResolvedValueOnce(null)
    await expect(currentAccount()).rejects.toThrow('连接失败')
    expect(await currentAccount()).toBeNull()
    expect(call.mock.calls).toEqual([['account.current'], ['account.current']])
  })
})
