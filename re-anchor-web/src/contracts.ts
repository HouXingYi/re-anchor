import type {
  Advice,
  Appearance,
  Analysis,
  FP,
  Listing,
  ResolutionIssue,
  SavedCase,
  Snapshot,
  Target,
} from '../../contracts/policy'
export type * from '../../contracts/policy'

export type Workspace = 'browse' | 'policies' | 'healing' | 'testing'
export interface Environment {
  id: string
  name: string
}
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
  summary?: string
  intent: string
  fingerprint: FP
  candidates: Candidate[]
  appearance?: Appearance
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
export type Detail = Target & { snapshot: Snapshot; report?: Analysis }
export type Sample = SavedCase & {
  snapshot: Snapshot
  fingerprint?: FP
  before?: { snapshot: Snapshot; fingerprint: FP }
  report?: Analysis
}
export const emptyListing = (): Listing => ({
  policies: [],
  rules: [],
  targets: [],
  todos: [],
  cases: [],
})

export interface Fixture {
  id: string
  name: string
  description: string
  group: string
  expected: string[]
}
export interface TestResult {
  id: string
  name?: string
  passed?: boolean
  actual: string[] | null
  expected: string[]
  durationMs: number
  source?: string
  reason?: string
  decision?: string
  raw?: { actual: string[] | null; durationMs: number; decision?: string }
  sdkVersion?: string
  details?: {
    signals?: { kind: string; weight: number }[]
    candidates?: {
      key: string
      label?: string
      direct: boolean
      score: number
      featureScores: number[]
      winner: boolean
    }[]
    conflicts?: { reasonCode: string; unitRef?: string }[]
    missingUnits?: string[]
    note?: string
  }
  analysis?: Analysis
}
export type ReportEntry = {
  id: string
  createdAt: string
  sdkVersion: string
  results: TestResult[]
}
