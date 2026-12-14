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
  const { ask } = await import('./agentJobs')
  return { client, ask, request, listeners }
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
  it('AI 按轮次等待澄清并在同一任务上续答', async () => {
    const { ask, request } = await host([
      { jobId: 'j', turn: 1, status: 'QUEUED' },
      {
        jobId: 'j',
        turn: 1,
        status: 'WAITING_USER',
        result: { mode: 'fixture', kind: 'clarify', question: '包括新增吗？' },
      },
      {
        jobId: 'j',
        turn: 2,
        status: 'COMPLETED',
        result: { mode: 'fixture', kind: 'intent', intent: '包括新增' },
      },
    ])
    const prior = await ask('suggestIntent', { hasPeers: true })
    expect(prior.mode).toBe('fixture')
    const result = await ask('suggestIntent', { feedback: '包括新增' }, { prior })
    expect(result.intent).toBe('包括新增')
    expect(request).toHaveBeenLastCalledWith('api', {
      method: 'POST',
      path: '/ai-jobs/j/turns',
      body: { turn: 1, context: { feedback: '包括新增' } },
    })
  })
  it('L2 仅关联失败运行，取消时撤销排队的 AI 请求', async () => {
    const { ask, request } = await host([{ jobId: 'j', turn: 1, status: 'RUNNING' }])
    const ctl = new AbortController()
    const result = ask(
      'repair',
      { intent: '逐行编辑' },
      { signal: ctl.signal, runId: 'failed-run' },
    )
    ctl.abort()
    await expect(result).rejects.toThrow('已取消分析')
    expect(request).toHaveBeenNthCalledWith(1, 'api', {
      path: '/ai-jobs',
      method: 'POST',
      body: { operation: 'repair', context: { intent: '逐行编辑' }, runId: 'failed-run' },
    })
    expect(request).toHaveBeenLastCalledWith('api', {
      path: '/ai-jobs/j/cancel',
      method: 'POST',
      body: {},
    })
  })
})
