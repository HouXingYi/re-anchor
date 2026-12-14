import type { Evidence, Fingerprint } from '../contracts'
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
    JSON.stringify(a.items) === JSON.stringify(b.items)
  )
}

/** Compare against a fresh query at confirmation time, even if no invalidation event arrived. */
export async function recheckEvidence(fingerprint: Fingerprint, previous: Evidence) {
  const current = await invoke<Evidence>('matcher.preview', { fingerprint })
  return canPublish(current) && sameEvidence(current, previous) ? current : undefined
}
