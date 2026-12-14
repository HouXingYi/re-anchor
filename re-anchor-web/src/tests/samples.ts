import type { Fingerprint, Task, Run, Step } from '../contracts'

export const fingerprint: Fingerprint = {
  schemaVersion: 1,
  enginePolicy: 'dom-v1',
  intent: '识别订单中的商品操作',
  scope: { origin: 'https://example.org', pathPrefix: '/orders', roots: [] },
  units: { css: '[data-item]', unitKey: 'data-item' },
  identity: { expected: 'CB-201' },
  target: {
    cardinality: 'one',
    css: ['.edit'],
    exclude: [{ kind: 'ancestor', css: '.address' }],
    signals: [{ kind: 'tag', equals: 'button' }],
  },
  verify: { coverage: 'specifiedUnit', empty: 'reject' },
}
export const step: Step = {
  id: 'step-1',
  action: 'click',
  intent: '展开包裹',
  risk: 'possibleWrite',
  locator: { ...fingerprint, intent: '展开包裹' },
}
export const task: Task = {
  id: 't1',
  taskId: 't1',
  envId: 'env',
  name: '订单检查',
  startUrl: 'https://example.org/orders',
  activeRev: 3,
  revision: 3,
  steps: [step],
  pathDigest: 'approved-path',
  fingerprint,
}
export const failedRun: Run = {
  runId: 'run1',
  taskId: task.id,
  revision: 3,
  status: 'FAILED',
  targetChecked: true,
  reasonCode: 'TARGET_MISSING',
  observation: { decision: 'mismatch', source: 'none' },
}
