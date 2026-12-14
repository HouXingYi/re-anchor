/** Wire values only. No live page, DOM handles or credentials cross this interface. */
export type Workspace = 'browse' | 'replay' | 'testing'
export interface Environment {
  id: string
  name: string
  state?: string
}

export type Scope = 'one' | 'onePerUnit' | 'many'
export type Risk = 'read' | 'possibleWrite' | 'unknown'
export interface Fingerprint {
  schemaVersion: number
  enginePolicy: string
  intent: string
  scope: { origin: string; pathPrefix?: string; roots: { kind: string }[] }
  region?: { css: string }
  units?: { css: string; unitKey?: string }
  identity?: { expected: string }
  target: {
    cardinality: Scope
    css: string[]
    signals?: { kind: string; equals?: string; name?: string; css?: string }[]
    exclude?: { kind: string; css?: string }[]
  }
  verify?: { coverage: string; empty: string; ready?: string }
}

export interface Step {
  id?: string
  action: string
  intent: string
  risk?: Risk
  locator: Fingerprint
  after?: unknown[]
}

export interface Candidate {
  name: string
  fingerprint: Fingerprint
  explanation?: string
}

export interface PickedTarget {
  intent: string
  fingerprint: Fingerprint
  candidates: Candidate[]
  summary?: string
}

export interface Evidence {
  count: number
  decision: string
  reasonCode?: string
  rawCount?: number
  missingUnits?: string[]
  conflicts?: unknown[]
  source: string
  contextRevision: number
  documentEpoch: string
  sdkVersion: string
  items?: string[]
  labels?: string[]
  verification?: { rawCount?: number; coveredUnits?: string[]; unitCount?: number }
}

export interface Revision {
  revision: number
  fingerprint: Fingerprint
  steps: Step[]
  startUrl: string
  confirmedAt?: string
  reason?: string
}

export type Schedule = {
  enabled: boolean
  cadence: 'daily' | 'weekly' | 'monthly' | 'custom'
  days?: number
  nextAt?: string
}

export interface Task extends Revision {
  id: string
  taskId: string
  activeRev: number
  name: string
  envId: string
  schedule?: Schedule
  pathDigest: string
  grants?: { id: string; mode: string; state: string }[]
}

export interface Run {
  envId?: string
  id?: string
  runId: string
  taskId: string
  status: string
  revision?: number
  trigger?: string
  startedAt?: string
  finishedAt?: string
  endedAt?: string
  result?: { observation?: Partial<Evidence>; message?: string }
  stepEvents?: { stepNo: number; status: string; events: { at: string }[] }[]
  steps?: Step[]
  stepNo?: number
  total?: number
  message?: string
  decision?: string
  targetChecked?: boolean
  hitCount?: number | null
  reasonCode?: string
  observation?: Partial<Evidence>
}

export interface Repair {
  id: string
  proofRunId?: string
  runId: string
  baseRevision: number
  positionKey: string
  fingerprint: Fingerprint
  diff?: unknown
  status: string
}

export interface AIResult {
  toolCallId?: string
  job?: { id: string; operation: string; turn: number; toolCallId?: string }
  mode?: string
  kind?: string
  question?: string
  intent?: string
  suggestions?: string[]
  candidates?: {
    ref: string
    name: string
    explanation?: string
    css?: string | string[]
    cardinality?: Scope
  }[]
  risks?: { stepNo: number; risk: Risk; reason: string }[]
}

export interface SnapshotNode {
  tag: string
  attrs: Record<string, string>
  children: SnapshotNode[]
  text?: string
}

export interface Snapshot {
  tree: SnapshotNode
  truncated: boolean
  count: number
  sdkVersion: string
}

export interface Sample {
  id: string
  caseId?: string
  fixture?: string
  name: string
  version: number
  expected: string[]
  snapshot: Snapshot | SnapshotNode
  fingerprint: Fingerprint
  description?: string
  actual?: string[]
  source: 'fixture' | 'snapshot'
  versions?: Sample[]
}

export interface Fixture {
  id: string
  name: string
  description: string
  expected: string[]
  group: string
}

export interface TestResult {
  id: string
  name?: string
  passed?: boolean
  actual: string[] | null
  expected: string[]
  durationMs: number
  stage?: string
  source?: string
  reason?: string
  status?: string
  decision?: string
  raw?: { actual: string[] | null; durationMs: number; decision?: string }
}
