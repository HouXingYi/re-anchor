import type { Fingerprint, Candidate, Task, Run, AIResult } from '../contracts'
import { maskText } from '../privacy'

interface RepairOption {
  name: string
  css: string
  signals?: Fingerprint['target']['signals']
  explanation?: string
}

function priorStrategies(fingerprint: Fingerprint) {
  const options: RepairOption[] = []
  for (const signal of fingerprint.target.signals || []) {
    if (
      signal.kind === 'attribute' &&
      signal.name &&
      /^[\w-]+$/.test(signal.name) &&
      signal.equals &&
      typeof signal.equals === 'string'
    )
      options.push({
        name: '保留原业务属性',
        css: '[' + signal.name + '="' + CSS.escape(signal.equals) + '"]',
      })
    if (signal.kind === 'name' && signal.equals)
      options.push({
        name: '沿用可访问名称',
        css: '[aria-label="' + CSS.escape(signal.equals) + '"]',
      })
    if (signal.kind === 'role' && signal.equals === 'button' && fingerprint.units)
      options.push({ name: '逐行核对按钮角色', css: 'button, [role="button"]' })
  }
  return options.filter((item) => !fingerprint.target.css.includes(item.css)).slice(0, 8)
}

const blocked = new Set([
  'AUTH_EXPIRED',
  'OBJECT_MISSING',
  'IDENTITY_UNPROVEN',
  'ROOT_UNAVAILABLE',
  'STEP_NOT_FOUND',
  'AMBIGUOUS',
  'COVERAGE_UNPROVEN',
  'BUDGET_EXCEEDED',
  'SCOPE_UNRESOLVED',
  'TIMEOUT',
  'NOT_READY',
  'INVALID_SELECTOR',
])

export function repairTarget(run: Run, task: Task) {
  const decision = run.observation?.decision || run.decision
  const eligible =
    run.status === 'FAILED' &&
    run.revision === task.activeRev &&
    decision === 'mismatch' &&
    run.observation?.source !== 'local' &&
    !blocked.has(run.reasonCode || '')
  if (!eligible) return
  if (run.targetChecked) return { fingerprint: task.fingerprint, positionKey: 'target' }
  const step = run.stepNo ? task.steps[run.stepNo - 1] : undefined
  if (step?.locator && step.id) return { fingerprint: step.locator, positionKey: step.id }
}

export function repairOptions(fingerprint: Fingerprint, fresh: Candidate[], css: string) {
  const options = priorStrategies(fingerprint)
  fresh.forEach((item, index) =>
    options.unshift({
      name: '本页结构候选 ' + (index + 1),
      explanation: item.explanation,
      css: item.fingerprint.target.css[0],
      signals: item.fingerprint.target.signals,
    }),
  )
  const manual = css.trim()
  if (manual && !options.some((option) => option.css === manual))
    options.push({ name: '人工修订条件', css: manual })
  return options
}

export function proposedFingerprint(
  original: Fingerprint,
  css: string,
  option?: RepairOption,
): Fingerprint {
  const signals = option?.signals || original.target.signals
  // Deliberately preserve the old scope, identity, must/exclude conditions and intent.
  return { ...original, target: { ...original.target, css: [css.trim()], signals } }
}

export function rankRepairs(options: RepairOption[], suggestion?: AIResult) {
  const ranks = new Map(
    suggestion?.candidates?.map((candidate, index) => [candidate.ref, { candidate, index }]),
  )
  return options
    .map((option, index) => {
      const rank = ranks.get('c' + index)
      return {
        ...option,
        index,
        recommendation: rank?.candidate,
        rank: rank?.index ?? Number.MAX_SAFE_INTEGER,
      }
    })
    .sort((a, b) => a.rank - b.rank)
}

export function repairContext(
  fingerprint: Fingerprint,
  options: RepairOption[],
  feedback: string,
  reasonCode?: string,
) {
  const { target, intent } = fingerprint
  return {
    intent: maskText(intent),
    scope: target.cardinality,
    reasonCode: reasonCode || 'MISMATCH',
    ...(feedback.trim() && { feedback: maskText(feedback) }),
    features: options.map(
      (option, index) =>
        'c' +
        index +
        ' · ' +
        (option.signals || target.signals || []).map((signal) => signal.kind).join('、'),
    ),
    candidates: options.map((option, index) => ({
      ref: 'c' + index,
      cardinality: target.cardinality,
      name: option.name,
    })),
  }
}
