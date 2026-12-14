import type { Fingerprint, Snapshot } from '../contracts'

/** In-memory bridge, imported only by Vite dev when no Electron preload is installed. */
import type { StudioBridge, WireEvent } from '../bridge'
import { DemoStore, type ApiRequest } from './store'
import { productFingerprint, matchProducts, fixtures, runFixture, samplePage } from './fixtures'

const store = new DemoStore()

const listeners = new Set<(evt: WireEvent) => void>()

const emit = (type: string, payload: unknown) => listeners.forEach((fn) => fn({ type, payload }))
let recording = false,
  picking = false
export function demoAction(intent: string, key?: string) {
  if (picking && key) {
    picking = recording = false
    emit('demo.pick', false)
    emit('capture.picked', {
      fingerprint: productFingerprint(key),
      intent: productFingerprint(key).intent,
      candidates: [
        { name: '指定商品', fingerprint: productFingerprint(key) },
        { name: '全部商品', fingerprint: productFingerprint() },
      ],
    })
    return true
  }
  if (recording)
    emit('capture.step', {
      action: 'click',
      intent,
      locator: productFingerprint(key),
      risk: key ? 'unknown' : 'read',
      after: [],
    })
  return false
}

function preview(fingerprint: Fingerprint) {
  const result = matchProducts(fingerprint)
  emit('demo.highlight', result.items)
  return result
}

let timer = 0
function advance() {
  const run = store.runs[0]
  if (!run || run.status !== 'RUNNING') return
  const step = run.steps?.[run.stepNo ?? 0]
  if (step) {
    run.stepNo = (run.stepNo ?? 0) + 1
    emit('replay.progress', { ...run, message: step.intent })
    timer = window.setTimeout(advance, 700)
    return
  }
  emit('demo.expand', true)
  const observation = preview(store.task(run.taskId).fingerprint)
  Object.assign(run, {
    targetChecked: true,
    status: observation.decision === 'matched' ? 'SUCCEEDED' : 'FAILED',
    observation,
    hitCount: observation.count,
  })
  emit('replay.progress', { ...run })
}

function startReplay(payload: { taskId: string }) {
  const task = store.task(payload.taskId)
  const runId = crypto.randomUUID()
  store.runs.unshift({
    ...payload,
    runId,
    stepNo: 0,
    total: task.steps.length,
    steps: task.steps,
    status: 'RUNNING',
    revision: task.activeRev,
    startedAt: new Date().toISOString(),
  })
  timer = window.setTimeout(advance, 700)
  return { runId }
}

function controlReplay(status: 'CANCELLED' | 'PAUSED' | 'RUNNING') {
  clearTimeout(timer)
  const run = store.runs[0]
  run.status = status
  emit('replay.progress', { ...run })
  if (status === 'RUNNING') timer = window.setTimeout(advance, 500)
}

interface DemoPayload {
  fingerprint: Fingerprint
  enabled?: boolean
  snapshot?: Snapshot
  caseIds: string[]
  taskId: string
}

export const demoBridge: StudioBridge = {
  subscribe(listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  async request(method, data = {}) {
    const payload = data as DemoPayload
    switch (method) {
      case 'api':
        return structuredClone(store.request(data as ApiRequest))
      case 'workspace.set':
        emit('demo.highlight', [])
        emit('demo.block', false)
        break
      case 'capture.start':
        recording = true
        break
      case 'capture.stop':
        recording = false
        break
      case 'capture.pick':
      case 'capture.cancel':
        picking = method === 'capture.pick'
        emit('demo.pick', picking)
        break
      case 'capture.snapshot':
        return samplePage()
      case 'matcher.clear':
        emit('demo.highlight', [])
        break
      case 'matcher.preview':
        return preview(payload.fingerprint)
      case 'matcher.block':
        if (payload.enabled) preview(payload.fingerprint)
        else emit('demo.highlight', [])
        emit('demo.block', payload.enabled)
        break
      case 'replay.start':
        return startReplay(payload)
      case 'replay.stop':
        controlReplay('CANCELLED')
        break
      case 'replay.pause':
        controlReplay('PAUSED')
        break
      case 'replay.resume':
        controlReplay('RUNNING')
        break
      case 'testing.list':
        return fixtures
      case 'testing.run':
        return payload.snapshot
          ? runFixture('snapshot', payload.fingerprint, payload.snapshot)
          : payload.caseIds.map((id) => runFixture(id))
    }
    return { ok: true }
  },
}
