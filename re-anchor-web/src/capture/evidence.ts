import { dequal } from 'dequal/lite'
import type { Evidence, FP } from '../contracts'
import { invoke } from '../bridge'

export function canPublish(evidence?: Evidence) {
  return (
    evidence?.decision === 'matched' &&
    evidence.count > 0 &&
    !evidence.missingUnits?.length &&
    !evidence.conflicts?.length
  )
}

export function sameEvidence(a: Evidence, b: Evidence) {
  return (
    a.documentEpoch === b.documentEpoch &&
    a.contextRevision === b.contextRevision &&
    a.count === b.count &&
    a.decision === b.decision &&
    dequal(a.items, b.items)
  )
}

/** Compare against a fresh query at confirmation time, even if no invalidation event arrived. */
export async function recheckEvidence(fingerprint: FP, previous: Evidence) {
  const current = await invoke<Evidence>('matcher.preview', { fingerprint })
  return canPublish(current) && sameEvidence(current, previous) ? current : undefined
}
