import type { Advice, FP, Listing, ResolutionIssue, Snapshot, Target } from '../../contracts/policy'
export type * from '../../contracts/policy'

export type Workspace = 'browse' | 'policies'
export interface Candidate {
  name: string
  fingerprint: FP
  count?: number
  explanation?: string
}
export type ConfigResult = Omit<Advice, 'groups'> & {
  picks: PickedTarget[]
  unresolved: string[]
  issues?: ResolutionIssue[]
  fragmented?: string
  directChoice?: boolean
}
export interface PickedTarget {
  name?: string
  ids?: string[]
  layers?: { id: string; name: string }[]
  layerId?: string
  evidenceId?: string
  summary?: string
  intent: string
  fingerprint: FP
  candidates: Candidate[]
  clarification?: { kind: string; heading?: string; linkCount?: number }
}
export interface Evidence {
  count: number
  decision: string
  documentEpoch: string
  contextRevision: number
  source: string
  sdkVersion: string
  reasonCode?: string
  items?: string[]
  labels?: string[]
  conflicts?: unknown[]
  missingUnits?: string[]
}
export interface Destination {
  policyId?: string
  ruleId?: string
  replace?: Target
}
export type Detail = Target & { snapshot: Snapshot }
export const emptyListing = (): Listing => ({
  policies: [],
  rules: [],
  targets: [],
})
