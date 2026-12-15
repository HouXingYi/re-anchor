import { afterEach, describe, expect, it, vi } from 'vitest'

import type { StudioBridge, WireEvent } from './bridge'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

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
})
