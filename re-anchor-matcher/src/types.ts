export type Feature =
  | { kind: 'role' | 'name' | 'text' | 'tag'; equals: string }
  | { kind: 'attribute'; name: string; equals: string }
  | { kind: 'ancestor' | 'self' | 'descendant' | 'layoutDescendant' | 'adjacent'; css: string }
  | { kind: 'visible'; equals: boolean }
  | { kind: 'any' | 'all'; conditions: Feature[] }
  | { kind: 'not'; condition: Feature }

export type Signal = Feature & { weight: number }
export type RowField = {
  css: string
  op: 'contains' | 'equals' | 'lt' | 'gt' | 'lte' | 'gte'
  value: string
  attribute?: string
}
export type RowCondition = RowField & { and?: RowField[] }
export type LayoutGroup = {
  anchorCss: string
  side: 'left' | 'right'
  rows: number
  columns: number
  row?: number
  column?: number
  cells?: { row: number; column: number }[]
}
export type PopupAnchor =
  | { triggerCss: string; relation: 'idref' }
  | { triggerCss: string; relation: 'container'; containerCss: string }
export type RootHop =
  | { kind: 'openShadow'; host: { css: string } }
  | { kind: 'frame'; host: { css: string }; origin: string; pathHint?: string }

export type FingerprintV1 = {
  schemaVersion: 1
  enginePolicy: 'dom-v1'
  intent: string
  mode?: 'specific' | 'position' | 'many' | 'condition'
  position?: number
  condition?: RowCondition
  scope: { origin: string; pathPrefix: string; roots: RootHop[] }
  region?: { css: string; cardinality: 'one'; heading?: { css: string; equals: string } }
  units?: { css: string; unitKey?: string; must?: Feature[] }
  identity?: { kind: 'unitKeyEquals'; key: string; expected: string }
  target: {
    cardinality: 'one' | 'onePerUnit' | 'many'
    layoutGroup?: LayoutGroup
    popup?: PopupAnchor
    take?: number
    css: string[]
    must: Feature[]
    exclude: Feature[]
    signals: Signal[]
  }
  verify: {
    ready: 'regionVisible' | 'documentReady'
    readyCss?: string
    emptyCss?: string
    coverage: 'eachUnit' | 'specifiedUnit' | 'target'
    empty: 'requireEvidence' | 'reject'
  }
}

export type Plan = {
  readonly bundle: FingerprintV1
  readonly selectors: readonly string[]
  readonly attributes: readonly string[]
  readonly sdkVersion: string
}
export type Mode = 'live' | 'verify' | 'css'
export type Decision = 'matched' | 'waiting' | 'empty' | 'uncertain' | 'mismatch' | 'unavailable'
export type NodeRef = { rootId: string; epoch: string; token: string }
export type Evidence = {
  reasonCode: string
  unitRef?: string
  score?: number
  runnerUpGap?: number
  rootHop?: number
  featureScores?: number[]
}
export type VerificationEvidence = {
  rawCount: number
  unitCount: number | null
  coveredUnits: string[]
  excluded: { reason: string; count: number }[]
  candidates?: {
    ref: NodeRef
    score: number
    direct: boolean
    featureScores: number[]
    winner: boolean
  }[]
}
export type MatchResult = {
  decision: Decision
  reasonCode?: string
  source: 'direct' | 'local' | 'none'
  targets: NodeRef[]
  conflicts: Evidence[]
  missingUnits: string[]
  verification?: VerificationEvidence
  elapsedMs: number
  documentEpoch: string
  contextRevision: number
  sdkVersion: string
}
export type Delta = { sequence: number; added: NodeRef[]; removed: NodeRef[]; current: MatchResult }
export interface RootAdapter {
  query(plan: Plan, mode: Mode): MatchResult | Promise<MatchResult>
  observe(plan: Plan, onChange: (delta: Delta) => void): () => void
}
export interface LocalRootAdapter extends RootAdapter {
  query(plan: Plan, mode: Mode): MatchResult
  resolve(ref: NodeRef): Element | null
  checkTarget(plan: Plan, path: EventTarget[]): 'match' | 'exclude' | 'uncertain'
}

export type DomRoot = Document | ShadowRoot
