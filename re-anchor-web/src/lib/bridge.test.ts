/**
 * 本文件职责：验证桌面桥接模块（bridge.ts）的事件订阅/退订、原生视图隐藏及 API 透传行为。
 * 在界面/业务链路中的位置：src/lib/ 层的单元测试，保障前端与桌面宿主通信协议不发生回归。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { StudioBridge, WireEvent } from './bridge'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

/**
 * 构造模拟的 window.reAnchor 宿主环境并动态加载 bridge 模块。
 *
 * @param sequence 预设的宿主返回值队列
 */
async function host(sequence: unknown[]) {
  const listeners = new Set<(event: WireEvent) => void>()
  const request = vi.fn<StudioBridge['request']>().mockImplementation(async () => sequence.shift())
  const bridge: StudioBridge = {
    request,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  vi.stubGlobal('window', { reAnchor: bridge, setTimeout: (fn: () => void) => fn() })
  const client = await import('./bridge')
  await client.connect()
  return { client, request, listeners }
}

describe('桌面桥协议', () => {
  it('隐藏原生视图并解除事件订阅', async () => {
    const { client, request, listeners } = await host([])
    const stop = client.subscribe(() => {})
    expect(listeners.size).toBe(1)
    await client.hideView()
    expect(request).toHaveBeenCalledWith('view.bounds', {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      visible: false,
    })
    stop()
    expect(listeners.size).toBe(0)
  })
  it('API 请求通过宿主发送完整 URL 范围与查询条件', async () => {
    const { client, request } = await host([[]])
    const fields = { pattern: '^https://example[.]com/item[?]page=3#top$' }
    await client.api('/rules/101', 'PATCH', fields)
    expect(request).toHaveBeenCalledWith('api', {
      path: '/rules/101',
      method: 'PATCH',
      body: fields,
    })
  })
  it('后台标签的预览清理只发送到原标签', async () => {
    const { client, request } = await host([])
    await client.stopPreview('tab-a', 3)
    expect(request.mock.calls).toEqual([
      ['matcher.block', { enabled: false, tabId: 'tab-a', activation: 3 }],
      ['matcher.clear', { tabId: 'tab-a', activation: 3 }],
    ])
  })
  it('采集发布携带标签和激活代次，但不改变后端业务数据', async () => {
    const { client, request } = await host([{}])
    const batch = { targets: ['draft'] }
    await client.api('/captures', 'POST', batch, 'tab-a', 3)
    expect(request).toHaveBeenCalledExactlyOnceWith('api', {
      path: '/captures',
      method: 'POST',
      body: batch,
      tabId: 'tab-a',
      activation: 3,
    })
  })
})
